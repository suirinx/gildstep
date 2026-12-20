import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Compass,
  Copy,
  Cpu,
  Download,
  FileCode2,
  Filter,
  GitCompareArrows,
  Layers,
  LineChart,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload
} from 'lucide-react'
import {
  QUANT_BACKTEST_STRATEGIES,
  QUANT_FACTOR_STRATEGIES,
  SCREENING_FUNNEL_TIERS,
  US_SECTOR_PRESETS,
  type AssetClass,
  type CurrencyCode,
  type EtfRotationResult,
  type Market,
  type MergedDeclarativeStrategyDefinition,
  type PriceUnit,
  type QuantBacktestEquityPoint,
  type QuantBacktestSensitivityCell,
  type QuantBacktestStrategyId,
  type QuantFactorStrategyId,
  type ScreeningEvidenceItem,
  type ScreeningEvidenceKind,
  type ScreeningFunnelCandidate,
  type ScreeningFunnelTier,
  type UsSectorPresetId,
  type WalkForwardSplitSummary
} from '@shared/types/domain'
import {
  BUILTIN_DECLARATIVE_STRATEGIES,
  parseCustomStrategyDocument,
  type DeclarativeStrategyCategory
} from '@shared/engine/strategyRegistry'
import { buildPosteriorWeightsMap } from '@shared/engine/strategyCalibration'
import { getMarketLabels } from '@shared/engine/riskExposure'
import { formatDate, formatMoney, formatNumber, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { StrategyConsensusBar, type StrategyConsensusItem } from '../v195/StrategyConsensusBar'
import { CustomStrategyBacktestSection } from './CustomStrategyBacktestSection'

export type QuantSubTabId = 'screener' | 'funnel' | 'rotation' | 'backtest'

export interface QuantLabPanelProps {
  initialSubTab?: QuantSubTabId
  initialCustomStrategiesOpen?: boolean
}

const SAMPLE_CUSTOM_STRATEGY_YAML = `# Gildstep Declarative Strategy Sample (YAML)
strategies:
  - strategyId: custom_quality_dip
    nameEn: "Quality Dip Watch"
    nameZh: "Quality Dip Watch"
    category: fundamental
    minBars: 20
    requiresFundamentals: true
    enabled: true
    descriptionEn: "Screens quality equities with RSI14 <= 42, ROE >= 15%, and PE-TTM <= 28."
    descriptionZh: "RSI14 <= 42, ROE >= 15%, PE-TTM <= 28."
    invalidationEn: "Invalidated if ROE drops below 10% or PE-TTM rises above 40."
    invalidationZh: "ROE < 10% or PE-TTM > 40."
    ruleCombinator: all
    rules:
      - metric: rsi14
        operator: lte
        value: 42
        weight: 40
      - metric: roe_pct
        operator: gte
        value: 15
        weight: 35
      - metric: pe_ttm
        operator: between
        valueMin: 5
        valueMax: 28
        weight: 25
`

const SVG_WIDTH = 760
const SVG_HEIGHT = 220
const PAD_LEFT = 14
const PAD_RIGHT = 66
const PAD_TOP = 16
const PAD_BOTTOM = 28
const PLOT_W = SVG_WIDTH - PAD_LEFT - PAD_RIGHT
const PLOT_H = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM

function formatBpsPct(locale: AppLocale, bps: number | null | undefined, showSign = false): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const absFormatted = formatPercent(locale, Math.abs(bps) / 10_000, 2)
  if (bps < 0) return `-${absFormatted}`
  if (showSign && bps > 0) return `+${absFormatted}`
  return absFormatted
}

function formatDrawdownBps(locale: AppLocale, bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const absBps = Math.abs(bps)
  if (absBps === 0) return formatPercent(locale, 0, 2)
  return `-${formatPercent(locale, absBps / 10_000, 2)}`
}

function pnlColor(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return 'var(--ink-muted)'
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

function rotationRegimeTone(regime: EtfRotationResult['regimeMode']): BadgeTone {
  if (regime === 'invested') return 'ok'
  if (regime === 'defensive_cash') return 'warn'
  return 'neutral'
}

function reserveSafetyTone(
  status: ScreeningFunnelCandidate['reserveSafetyStatus']
): BadgeTone {
  if (status === 'safe') return 'ok'
  if (status === 'caution') return 'warn'
  if (status === 'shortfall') return 'danger'
  return 'neutral'
}

function walkForwardVerdictTone(
  verdict: WalkForwardSplitSummary['robustnessVerdict']
): BadgeTone {
  if (verdict === 'robust') return 'ok'
  if (verdict === 'moderate') return 'warn'
  if (verdict === 'overfit_risk') return 'danger'
  return 'neutral'
}

function defaultWatchlistMetaForMarket(market: Market): {
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
} {
  switch (market) {
    case 'CN_A':
      return { currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' }
    case 'CN_ETF':
      return { currency: 'CNY', priceUnit: 'share', assetClass: 'etf' }
    case 'CN_OTC_FUND':
      return { currency: 'CNY', priceUnit: 'unit_nav', assetClass: 'mutual_fund' }
    case 'HK':
      return { currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' }
    case 'US':
      return { currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' }
    case 'JP':
      return { currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' }
    case 'KR':
      return { currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' }
    case 'GOLD_CN':
      return { currency: 'CNY', priceUnit: 'gram', assetClass: 'gold' }
    case 'GOLD_INTL':
      return { currency: 'USD', priceUnit: 'oz', assetClass: 'gold' }
    case 'CRYPTO':
      return { currency: 'USD', priceUnit: 'coin', assetClass: 'crypto' }
    case 'CASH_FI':
      return { currency: 'CNY', priceUnit: 'fiat', assetClass: 'fixed_income' }
    case 'NON_STANDARD':
    default:
      return { currency: 'CNY', priceUnit: 'fiat', assetClass: 'other' }
  }
}

function provenancePillStyle(kind: ScreeningEvidenceKind): {
  bg: string
  border: string
  text: string
} {
  switch (kind) {
    case 'observed':
      return {
        bg: 'var(--status-ok-soft)',
        border: 'var(--status-ok-border)',
        text: 'var(--status-ok)'
      }
    case 'inferred':
      return {
        bg: 'var(--accent-soft)',
        border: 'var(--accent-border)',
        text: 'var(--accent)'
      }
    case 'unknown':
    default:
      return {
        bg: 'var(--bg-subtle)',
        border: 'var(--border-hairline)',
        text: 'var(--ink-muted)'
      }
  }
}

function stabilityCellStyle(cell: QuantBacktestSensitivityCell): {
  bg: string
  border: string
  accent: string
} {
  if (cell.cagrBps === null) {
    return {
      bg: 'var(--bg-subtle)',
      border: 'var(--border-hairline)',
      accent: 'var(--ink-muted)'
    }
  }
  if (cell.cagrBps >= 800 || (cell.sharpeRatio !== null && cell.sharpeRatio >= 0.8 && cell.cagrBps > 0)) {
    return {
      bg: 'var(--status-ok-soft)',
      border: 'var(--status-ok-border)',
      accent: 'var(--status-ok)'
    }
  }
  if (cell.cagrBps > 0) {
    return {
      bg: 'var(--accent-soft)',
      border: 'var(--accent-border)',
      accent: 'var(--accent)'
    }
  }
  if (cell.cagrBps < 0) {
    return {
      bg: 'var(--status-danger-soft)',
      border: 'var(--status-danger-border)',
      accent: 'var(--status-danger)'
    }
  }
  return {
    bg: 'var(--bg-subtle)',
    border: 'var(--border-hairline)',
    accent: 'var(--ink-secondary)'
  }
}

function buildNavPath(
  points: readonly QuantBacktestEquityPoint[],
  accessor: (pt: QuantBacktestEquityPoint) => number | null,
  idxToX: (idx: number) => number,
  navToY: (nav: number) => number
): string {
  let d = ''
  let drawing = false
  for (let i = 0; i < points.length; i++) {
    const val = accessor(points[i])
    if (val === null || !Number.isFinite(val)) {
      drawing = false
      continue
    }
    const x = idxToX(i).toFixed(1)
    const y = navToY(val).toFixed(1)
    d += drawing ? ` L ${x} ${y}` : `M ${x} ${y}`
    drawing = true
  }
  return d
}

export function QuantLabPanel({
  initialSubTab = 'screener',
  initialCustomStrategiesOpen = false
}: QuantLabPanelProps) {
  const { t } = useTranslation('intel')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])

  const quantScreener = useAppStore((s) => s.quantScreener)
  const etfRotation = useAppStore((s) => s.etfRotation)
  const quantBacktest = useAppStore((s) => s.quantBacktest)
  const screeningFunnelResult = useAppStore((s) => s.screeningFunnelResult)
  const funnelPrewarmState = useAppStore((s) => s.funnelPrewarmState)
  const customStrategies = useAppStore((s) => s.customStrategies)
  const instrumentStrategies = useAppStore((s) => s.instrumentStrategies)
  const strategyCalibration = useAppStore((s) => s.strategyCalibration)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const watchlistItems = useAppStore((s) => s.watchlistItems)
  const settings = useAppStore((s) => s.settings)
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)
  const runningQuantScreener = useAppStore((s) => s.runningQuantScreener)
  const runningEtfRotation = useAppStore((s) => s.runningEtfRotation)
  const runningQuantBacktest = useAppStore((s) => s.runningQuantBacktest)
  const loadingScreeningFunnel = useAppStore((s) => s.loadingScreeningFunnel)
  const syncingBatchOhlcv = useAppStore((s) => s.syncingBatchOhlcv)

  const runQuantScreener = useAppStore((s) => s.runQuantScreener)
  const runScreeningFunnel = useAppStore((s) => s.runScreeningFunnel)
  const prewarmFunnelUniverse = useAppStore((s) => s.prewarmFunnelUniverse)
  const loadCustomStrategies = useAppStore((s) => s.loadCustomStrategies)
  const loadStrategyCalibration = useAppStore((s) => s.loadStrategyCalibration)
  const importCustomStrategies = useAppStore((s) => s.importCustomStrategies)
  const deleteCustomStrategy = useAppStore((s) => s.deleteCustomStrategy)
  const exportCustomStrategies = useAppStore((s) => s.exportCustomStrategies)
  const runEtfRotation = useAppStore((s) => s.runEtfRotation)
  const runQuantBacktest = useAppStore((s) => s.runQuantBacktest)
  const syncBatchOhlcv = useAppStore((s) => s.syncBatchOhlcv)
  const addWatchlistItem = useAppStore((s) => s.addWatchlistItem)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const pushToast = useAppStore((s) => s.pushToast)

  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  const [subTab, setSubTab] = useState<QuantSubTabId>(initialSubTab)
  const [customStratOpen, setCustomStratOpen] = useState<boolean>(initialCustomStrategiesOpen)
  const [importRawText, setImportRawText] = useState('')
  const [replaceExistingCustom, setReplaceExistingCustom] = useState(true)
  const [importingCustomStrat, setImportingCustomStrat] = useState(false)
  const [importSubmitError, setImportSubmitError] = useState<string | null>(null)
  const [deletingStrategyId, setDeletingStrategyId] = useState<string | null>(null)
  const [exportingFormat, setExportingFormat] = useState<'json' | 'yaml' | null>(null)
  const [dslPrompt, setDslPrompt] = useState('')
  const [generatingDsl, setGeneratingDsl] = useState(false)
  const [dslExplanation, setDslExplanation] = useState<string | null>(null)

  const agentDslGeneratorEnabled =
    agentFeatureConfig.enhancementsEnabled && agentFeatureConfig.toggles.customStrategyDslGenerator

  const handleGenerateCustomStrategyDsl = async () => {
    const prompt = dslPrompt.trim()
    if (!prompt || generatingDsl) return
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api || typeof api.generateCustomStrategyDsl !== 'function') return
    setGeneratingDsl(true)
    setDslExplanation(null)
    try {
      const res = await api.generateCustomStrategyDsl({
        prompt,
        locale: locale === 'en' ? 'en' : 'zh-CN'
      })
      if (res && res.ok) {
        setImportRawText(JSON.stringify({ strategies: [res.data.strategy] }, null, 2))
        setImportSubmitError(null)
        setDslExplanation(locale === 'en' ? res.data.explanationEn : res.data.explanationZh)
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'warn', title: res.message })
      }
    } finally {
      setGeneratingDsl(false)
    }
  }

  useEffect(() => {
    void loadCustomStrategies()
  }, [loadCustomStrategies])

  useEffect(() => {
    if (!strategyCalibration) {
      void loadStrategyCalibration()
    }
  }, [loadStrategyCalibration, strategyCalibration])

  const posteriorWeightsByStrategyId = useMemo(
    () => buildPosteriorWeightsMap(strategyCalibration),
    [strategyCalibration]
  )

  const provenanceLabel = (kind: ScreeningEvidenceKind): string => {
    switch (kind) {
      case 'observed':
        return t('quantEvidenceObserved', { defaultValue: 'Observed' })
      case 'inferred':
        return t('quantEvidenceInferred', { defaultValue: 'Inferred' })
      case 'unknown':
      default:
        return t('quantEvidenceAwaiting', { defaultValue: 'Awaiting' })
    }
  }

  const renderEvidenceList = (items: readonly ScreeningEvidenceItem[]) => (
    <div className="flex flex-col gap-1">
      {items.map((ev, idx) => {
        const pill = provenancePillStyle(ev.evidenceKind)
        return (
          <div
            key={`${ev.code}-${idx}`}
            data-evidence-code={ev.code}
            data-evidence-kind={ev.evidenceKind}
            data-evidence-source={ev.source}
            className="flex items-start gap-1.5 text-[11px] leading-[1.35]"
          >
            <span
              data-testid={`evidence-provenance-${ev.evidenceKind}`}
              className="mt-[1px] inline-flex shrink-0 items-center rounded-[4px] border px-1.5 py-[1px] text-[10px] font-medium tracking-[0.01em] whitespace-nowrap"
              style={{
                backgroundColor: pill.bg,
                borderColor: pill.border,
                color: pill.text
              }}
            >
              {provenanceLabel(ev.evidenceKind)}
            </span>
            <span
              className="min-w-0 flex-1 [overflow-wrap:anywhere]"
              style={{
                color: ev.evidenceKind === 'unknown' ? 'var(--ink-muted)' : 'var(--ink-secondary)'
              }}
            >
              <MaskedValue forceMask={privacyBlur} value={ev.text} />
            </span>
          </div>
        )
      })}
    </div>
  )

  // Screener controls
  const [screenerStrategy, setScreenerStrategy] = useState<QuantFactorStrategyId>(
    () => quantScreener?.strategyId ?? 'quality_value'
  )

  // 5-Tier Controlled Screening Funnel controls
  const [selectedTiers, setSelectedTiers] = useState<ScreeningFunnelTier[]>(() =>
    screeningFunnelResult?.tiersIncluded && screeningFunnelResult.tiersIncluded.length > 0
      ? [...screeningFunnelResult.tiersIncluded]
      : [...SCREENING_FUNNEL_TIERS]
  )
  const [usSector, setUsSector] = useState<UsSectorPresetId>(
    () => screeningFunnelResult?.usSector ?? 'all'
  )
  const [addingWatchKey, setAddingWatchKey] = useState<string | null>(null)
  const [addedWatchKeys, setAddedWatchKeys] = useState<Record<string, boolean>>({})

  // Rotation controls
  const [lookbackShortDraft, setLookbackShortDraft] = useState('20')
  const [lookbackLongDraft, setLookbackLongDraft] = useState('60')
  const [topNDraft, setTopNDraft] = useState('2')
  const [roundTripCostDraft, setRoundTripCostDraft] = useState('30')

  // Backtest controls
  const [backtestStrategy, setBacktestStrategy] = useState<QuantBacktestStrategyId>(
    () => quantBacktest?.strategyId ?? 'etf_dual_momentum'
  )
  const [commissionBpsDraft, setCommissionBpsDraft] = useState('10')
  const [slippageBpsDraft, setSlippageBpsDraft] = useState('5')
  const [enableWalkForward, setEnableWalkForward] = useState<boolean>(() =>
    Boolean(quantBacktest?.walkForward)
  )

  const watchlistKeySet = useMemo(() => {
    const set = new Set<string>()
    for (const item of watchlistItems) {
      set.add(`${item.market}:${item.symbol.toUpperCase()}`)
    }
    return set
  }, [watchlistItems])

  const funnelTierLabel = (tier: ScreeningFunnelTier): string => {
    switch (tier) {
      case 'L1_holdings':
        return t('funnelTierL1')
      case 'L2_watchlist':
        return t('funnelTierL2')
      case 'L3_core_etfs':
        return t('funnelTierL3')
      case 'L4_cn_us_sectors':
      default:
        return t('funnelTierL4')
    }
  }

  const usSectorLabel = (preset: UsSectorPresetId): string => {
    switch (preset) {
      case 'tech_semi':
        return t('funnelSectorTech')
      case 'healthcare':
        return t('funnelSectorHealth')
      case 'financials':
        return t('funnelSectorFin')
      case 'consumer':
        return t('funnelSectorCons')
      case 'energy_industrial':
        return t('funnelSectorEnergy')
      case 'dividend_defensive':
        return t('funnelSectorDiv')
      case 'all':
      default:
        return t('funnelSectorAll')
    }
  }

  const reserveSafetyLabel = (
    status: ScreeningFunnelCandidate['reserveSafetyStatus']
  ): string => {
    switch (status) {
      case 'safe':
        return t('funnelReserveSafe')
      case 'caution':
        return t('funnelReserveCaution')
      case 'shortfall':
        return t('funnelReserveShortfall')
      case 'unknown':
      default:
        return '--'
    }
  }

  const walkForwardVerdictLabel = (
    verdict: WalkForwardSplitSummary['robustnessVerdict']
  ): string => {
    switch (verdict) {
      case 'robust':
        return t('walkForwardRobust')
      case 'moderate':
        return t('walkForwardModerate')
      case 'overfit_risk':
        return t('walkForwardOverfit')
      case 'insufficient':
      default:
        return t('quantRegimeInsufficient')
    }
  }

  const handleToggleTier = (tier: ScreeningFunnelTier) => {
    setSelectedTiers((prev) => {
      if (prev.includes(tier)) {
        if (prev.length <= 1) return prev
        return prev.filter((item) => item !== tier)
      }
      return [...prev, tier]
    })
  }

  const handleRunScreeningFunnel = async () => {
    const res = await runScreeningFunnel({
      tiers: selectedTiers,
      usSector
    })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('settings:doctor.statusError'),
        description: ipcErrorText(res.error, locale)
      })
    }
  }

  const handlePrewarmFunnelUniverse = async () => {
    const res = await prewarmFunnelUniverse({
      tiers: selectedTiers,
      usSector
    })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('settings:doctor.statusError'),
          description: res.message || ipcErrorText(res.error, locale)
        })
      }
      return
    }
    pushToast({
      tone: res.data.offlineAborted ? 'warn' : 'ok',
      title: t('funnelPrewarmSummary', {
        synced: res.data.syncedCount,
        cached: res.data.alreadyCachedCount,
        failed: res.data.failedCount
      })
    })
    await runScreeningFunnel({
      tiers: selectedTiers,
      usSector
    })
  }

  const mergedStrategiesList: MergedDeclarativeStrategyDefinition[] = useMemo(() => {
    if (customStrategies && customStrategies.mergedStrategies.length > 0) {
      return customStrategies.mergedStrategies
    }
    return BUILTIN_DECLARATIVE_STRATEGIES.map((def) => ({
      ...def,
      source: 'builtin' as const,
      enabled: true
    }))
  }, [customStrategies])

  const builtinStratCount =
    customStrategies?.builtinCount ??
    mergedStrategiesList.filter((s) => s.source === 'builtin').length
  const customStratCount =
    customStrategies?.customCount ??
    mergedStrategiesList.filter((s) => s.source === 'custom').length

  const quantConsensusStrategies = useMemo<StrategyConsensusItem[]>(() => {
    if (instrumentStrategies && instrumentStrategies.strategies.length > 0) {
      return [
        ...instrumentStrategies.strategies,
        ...(instrumentStrategies.customStrategies ?? [])
      ]
    }
    return mergedStrategiesList.map((strat) => ({
      strategyId: strat.strategyId,
      name: locale === 'en' ? strat.nameEn : strat.nameZh,
      category: strat.category,
      source: 'custom' as const,
      triggered: false,
      score: 0,
      confidence: 'low' as const,
      evidence: [],
      invalidation: locale === 'en' ? strat.invalidationEn : strat.invalidationZh,
      missingDataNotes: [],
      status: 'unavailable' as const,
      bias: 'unavailable' as const
    }))
  }, [instrumentStrategies, locale, mergedStrategiesList])

  const liveImportValidation = useMemo(() => {
    const trimmed = importRawText.trim()
    if (!trimmed) return null
    return parseCustomStrategyDocument(trimmed)
  }, [importRawText])

  const strategyCategoryLabel = (cat: DeclarativeStrategyCategory): string => {
    switch (cat) {
      case 'trend':
        return t('customStratCatTrend')
      case 'mean_reversion':
        return t('customStratCatMeanRev')
      case 'breakout':
        return t('customStratCatBreakout')
      case 'fundamental':
        return t('customStratCatFundamental')
      case 'portfolio':
      default:
        return t('customStratCatPortfolio')
    }
  }

  const handleImportCustomStrategies = async () => {
    setImportSubmitError(null)
    const trimmed = importRawText.trim()
    if (!trimmed) {
      setImportSubmitError(t('customStratEmptyInput'))
      return
    }
    const check = parseCustomStrategyDocument(trimmed)
    if (!check.ok) {
      setImportSubmitError(check.errors.join(' | '))
      return
    }
    setImportingCustomStrat(true)
    try {
      const res = await importCustomStrategies(trimmed, replaceExistingCustom)
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          setImportSubmitError(res.message || ipcErrorText(res.error, locale))
        }
        return
      }
      setImportRawText('')
      pushToast({
        tone: res.data.skippedBuiltinCollisionIds.length > 0 ? 'warn' : 'ok',
        title: t('customStratImported', {
          imported: res.data.importedCount,
          updated: res.data.updatedCount
        }),
        description:
          res.data.skippedBuiltinCollisionIds.length > 0
            ? t('customStratSkippedBuiltin', {
                ids: res.data.skippedBuiltinCollisionIds.join(', ')
              })
            : undefined
      })
    } finally {
      setImportingCustomStrat(false)
    }
  }

  const handleDeleteCustomStrategy = async (strategyId: string) => {
    if (deletingStrategyId) return
    setDeletingStrategyId(strategyId)
    try {
      const res = await deleteCustomStrategy(strategyId)
      if (res?.ok && res.data.deleted) {
        pushToast({
          tone: 'ok',
          title: t('customStratDeleted', { id: strategyId })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('settings:doctor.statusError'),
          description: res.message || ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setDeletingStrategyId(null)
    }
  }

  const handleExportCustomStrategies = async (format: 'json' | 'yaml') => {
    if (exportingFormat) return
    setExportingFormat(format)
    try {
      const res = await exportCustomStrategies(format)
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('settings:doctor.statusError'),
            description: res.message || ipcErrorText(res.error, locale)
          })
        }
        return
      }
      if (res.data.count === 0) {
        pushToast({ tone: 'info', title: t('customStratExportEmpty') })
        return
      }
      try {
        await navigator.clipboard.writeText(res.data.content)
        pushToast({
          tone: 'ok',
          title: t('customStratExported', {
            count: res.data.count,
            format: format.toUpperCase()
          })
        })
      } catch {
        pushToast({ tone: 'warn', title: t('clipboardError') })
      }
    } finally {
      setExportingFormat(null)
    }
  }

  const handleAddCandidateToWatchlist = async (cand: ScreeningFunnelCandidate) => {
    const key = `${cand.market}:${cand.symbol.toUpperCase()}`
    if (addingWatchKey === key) return
    const meta = defaultWatchlistMetaForMarket(cand.market)
    setAddingWatchKey(key)
    try {
      const res = await addWatchlistItem({
        market: cand.market,
        symbol: cand.symbol.trim().toUpperCase(),
        name: cand.name.trim() || cand.symbol.trim().toUpperCase(),
        currency: meta.currency,
        priceUnit: meta.priceUnit,
        assetClass: meta.assetClass,
        strategyTag: cand.sectorTag || null,
        thesisNote: cand.reasons.length > 0 ? cand.reasons.join('; ') : null
      })
      if (res && res.ok) {
        setAddedWatchKeys((prev) => ({ ...prev, [key]: true }))
        pushToast({
          tone: 'ok',
          title: t('watchAdded', { name: ledgerText(cand.name || cand.symbol) })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('watchAddError'),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setAddingWatchKey((prev) => (prev === key ? null : prev))
    }
  }

  const screenerStrategyLabel = (id: QuantFactorStrategyId): string => {
    switch (id) {
      case 'low_vol_dividend':
        return t('quantStratLowVol')
      case 'momentum_anti_chase':
        return t('quantStratMomentum')
      case 'quality_value':
      default:
        return t('quantStratQuality')
    }
  }

  const backtestStrategyLabel = (id: QuantBacktestStrategyId): string => {
    switch (id) {
      case 'ma_trend_filter':
        return t('quantBtMaTrend')
      case 'dca_periodic':
        return t('quantBtDca')
      case 'etf_dual_momentum':
      default:
        return t('quantBtDualMom')
    }
  }

  const handleBatchSync = async () => {
    const res = await syncBatchOhlcv({
      includeHoldings: true,
      includeWatchlist: true,
      includeBuiltinBenchmarks: true
    })
    if (res && res.ok) {
      pushToast({
        tone: res.data.offlineAborted ? 'warn' : 'ok',
        title: t('quantBatchDone', {
          ok: res.data.succeededCount,
          total: res.data.requestedCount,
          bars: res.data.totalBarsUpserted
        })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('settings:doctor.statusError'),
        description: ipcErrorText(res.error, locale)
      })
    }
  }

  const handleRunScreener = async () => {
    const res = await runQuantScreener({
      strategyId: screenerStrategy,
      includeHoldings: true,
      includeWatchlist: true,
      includeBuiltinEtfs: true,
      limit: 30
    })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('settings:doctor.statusError'),
        description: ipcErrorText(res.error, locale)
      })
    }
  }

  const handleRunRotation = async () => {
    const lookbackShortDays = Math.max(5, Math.min(120, Number.parseInt(lookbackShortDraft, 10) || 20))
    const lookbackLongDays = Math.max(
      lookbackShortDays + 5,
      Math.min(250, Number.parseInt(lookbackLongDraft, 10) || 60)
    )
    const topN = Math.max(1, Math.min(8, Number.parseInt(topNDraft, 10) || 2))
    const roundTripCostBps = Math.max(0, Math.min(500, Number.parseInt(roundTripCostDraft, 10) || 30))

    const res = await runEtfRotation({
      lookbackShortDays,
      lookbackLongDays,
      topN,
      roundTripCostBps
    })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('settings:doctor.statusError'),
        description: ipcErrorText(res.error, locale)
      })
    }
  }

  const handleRunBacktest = async () => {
    const commissionBps = Math.max(0, Math.min(300, Number.parseInt(commissionBpsDraft, 10) || 10))
    const slippageBps = Math.max(0, Math.min(300, Number.parseInt(slippageBpsDraft, 10) || 5))

    const res = await runQuantBacktest({
      strategyId: backtestStrategy,
      commissionBps,
      slippageBps,
      enableWalkForward
    })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('settings:doctor.statusError'),
        description: ipcErrorText(res.error, locale)
      })
    }
  }

  const equityGeometry = useMemo(() => {
    const pts = quantBacktest?.equityCurve ?? []
    if (pts.length === 0) return null

    let minNav = 1.0
    let maxNav = 1.0
    let hasBenchmark = false
    for (const pt of pts) {
      if (Number.isFinite(pt.strategyNav)) {
        if (pt.strategyNav < minNav) minNav = pt.strategyNav
        if (pt.strategyNav > maxNav) maxNav = pt.strategyNav
      }
      if (pt.benchmarkNav !== null && Number.isFinite(pt.benchmarkNav)) {
        hasBenchmark = true
        if (pt.benchmarkNav < minNav) minNav = pt.benchmarkNav
        if (pt.benchmarkNav > maxNav) maxNav = pt.benchmarkNav
      }
    }

    const span = maxNav - minNav
    const pad = span > 0 ? span * 0.08 : 0.05
    const yMin = Math.max(0, minNav - pad)
    const yMax = maxNav + pad
    const denom = Math.max(yMax - yMin, 1e-6)

    const idxToX = (idx: number) =>
      pts.length <= 1 ? PAD_LEFT + PLOT_W / 2 : PAD_LEFT + (idx / (pts.length - 1)) * PLOT_W
    const navToY = (nav: number) => PAD_TOP + ((yMax - nav) / denom) * PLOT_H

    const yTicks = Array.from({ length: 4 }, (_, i) => {
      const ratio = i / 3
      const nav = yMax - ratio * (yMax - yMin)
      return { nav, y: PAD_TOP + ratio * PLOT_H }
    })

    const xTickCount = Math.min(5, pts.length)
    const xTicks: Array<{ x: number; label: string }> = []
    if (xTickCount === 1) {
      xTicks.push({
        x: idxToX(0),
        label: formatDate(locale, pts[0].date, { month: 'short', day: 'numeric' })
      })
    } else {
      const used = new Set<number>()
      for (let i = 0; i < xTickCount; i++) {
        const idx = Math.round((i / (xTickCount - 1)) * (pts.length - 1))
        if (used.has(idx)) continue
        used.add(idx)
        xTicks.push({
          x: idxToX(idx),
          label: formatDate(locale, pts[idx].date, { month: 'short', day: 'numeric' })
        })
      }
    }

    return {
      strategyPath: buildNavPath(pts, (p) => p.strategyNav, idxToX, navToY),
      benchmarkPath: hasBenchmark ? buildNavPath(pts, (p) => p.benchmarkNav, idxToX, navToY) : '',
      baselineY: navToY(1.0),
      yTicks,
      xTicks
    }
  }, [quantBacktest?.equityCurve, locale])

  return (
    <div className="flex flex-col gap-4" data-testid="quant-lab-panel">
      {/* Top Bar */}
      <section className="fv-panel overflow-hidden !p-0">
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Cpu size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h2
                className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('quantTitle')}
              </h2>
            </div>
            <p className="mt-1 mb-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {t('quantDesc')}
            </p>
          </div>

          <button
            type="button"
            data-testid="quant-batch-sync-btn"
            disabled={syncingBatchOhlcv}
            onClick={() => void handleBatchSync()}
            className="fv-btn shrink-0"
          >
            <RefreshCw
              size={13}
              strokeWidth={1.85}
              className={syncingBatchOhlcv ? 'fv-spin' : ''}
            />
            <span>{syncingBatchOhlcv ? t('quantBatchSyncing') : t('quantBatchSyncBtn')}</span>
          </button>
        </div>

        {/* 4 Sub-Tabs Navigation */}
        <div
          className="flex flex-wrap items-center px-4 py-2.5"
          style={{ backgroundColor: 'var(--bg-surface)' }}
        >
          <div
            role="tablist"
            aria-label={t('quantTitle')}
            className="fv-segmented flex-wrap"
          >
            {(
              [
                { id: 'screener', label: t('quantSubScreener'), icon: Filter },
                { id: 'funnel', label: t('funnelTitle'), icon: Layers },
                { id: 'rotation', label: t('quantSubRotation'), icon: Compass },
                { id: 'backtest', label: t('quantSubBacktest'), icon: LineChart }
              ] as const
            ).map((tab) => {
              const Icon = tab.icon
              const active = subTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-quant-tab={tab.id}
                  onClick={() => setSubTab(tab.id)}
                  className="fv-segmented-btn !h-7 !px-3"
                >
                  <Icon
                    size={13}
                    strokeWidth={active ? 2 : 1.75}
                    style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }}
                  />
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      </section>

      {/* v1.9.5 Multi-Strategy Consensus Bar (22 Built-In + Custom Strategies) */}
      <StrategyConsensusBar
        compact
        strategies={quantConsensusStrategies}
        locale={locale}
        privacyBlur={privacyBlur}
        symbolLabel={instrumentStrategies?.symbol ?? null}
        weightsByStrategyId={posteriorWeightsByStrategyId}
      />

      {/* SUB-TAB 1: MULTI-FACTOR SCREENER */}
      {subTab === 'screener' ? (
        <div className="flex flex-col gap-3.5" data-testid="quant-screener-panel">
          <div className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="fv-segmented flex-wrap">
              {QUANT_FACTOR_STRATEGIES.map((stratId) => {
                const active = screenerStrategy === stratId
                return (
                  <button
                    key={stratId}
                    type="button"
                    data-screener-strategy={stratId}
                    aria-pressed={active}
                    onClick={() => setScreenerStrategy(stratId)}
                    className="fv-segmented-btn"
                  >
                    {screenerStrategyLabel(stratId)}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              data-testid="quant-run-screener-btn"
              disabled={runningQuantScreener}
              onClick={() => void handleRunScreener()}
              className="fv-btn fv-btn-primary !h-7 !text-[12px]"
            >
              <Play size={12.5} strokeWidth={1.9} />
              <span>{runningQuantScreener ? t('quantRunning') : t('quantRunScreener')}</span>
            </button>
          </div>

          {quantScreener ? (
            <div
              data-testid="quant-universe-summary"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3.5 py-2 text-[12px] font-mono tabular-nums"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-secondary)'
              }}
            >
              <span>
                {t('quantUniverseSummary', {
                  total: quantScreener.universeCount,
                  qualified: quantScreener.qualifiedCount,
                  insufficient: quantScreener.insufficientDataCount
                })}
              </span>
              <Badge tone="accent">{screenerStrategyLabel(quantScreener.strategyId)}</Badge>
            </div>
          ) : null}

          {!quantScreener || quantScreener.items.length === 0 ? (
            <div
              data-testid="quant-screener-empty"
              className="rounded-[8px] border border-dashed px-6 py-10 text-center text-[12.5px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
            >
              {t('quantNoDataHint')}
            </div>
          ) : (
            <section className="fv-panel overflow-hidden !p-0">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px] tabular-nums">
                  <thead>
                    <tr
                      className="border-b text-left text-[11px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-3 py-2 font-medium">#</th>
                      <th className="px-3 py-2 font-medium">{t('symbol')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('actionScore')}</th>
                      <th className="px-3 py-2 font-medium">
                        {t('entryDialogs:dossier.indMaTrend')} / {t('overview:analytics.volatility')}
                      </th>
                      <th className="px-3 py-2 font-medium">
                        {t('quantWhySelectedTitle', { defaultValue: 'Why Selected' })} /{' '}
                        {t('quantWhyNowTitle', { defaultValue: 'Why Now' })}
                      </th>
                      <th className="px-3 py-2 text-right font-medium">{t('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quantScreener.items.map((item) => (
                      <tr
                        key={`${item.market}:${item.symbol}`}
                        className="fv-table-row"
                      >
                        <td
                          className="px-3 py-2.5 font-mono text-[11.5px] font-semibold tabular-nums whitespace-nowrap"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {item.rank}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="font-mono font-semibold tabular-nums"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {item.symbol}
                            </span>
                            <Badge tone="neutral">{marketLabels[item.market]}</Badge>
                            {item.sourceBucket === 'holding' ? (
                              <Badge tone="accent">{t('entryDialogs:dossier.holdingBadge')}</Badge>
                            ) : item.sourceBucket === 'watchlist' ? (
                              <Badge tone="ok">{t('entryDialogs:dossier.watchlistBadge')}</Badge>
                            ) : null}
                            {item.factorSource ? (
                              <span
                                data-testid={`quant-factor-source-${item.symbol}`}
                                data-factor-source={item.factorSource}
                              >
                                <Badge
                                  tone={item.factorSource === 'real_fundamentals' ? 'ok' : 'warn'}
                                >
                                  {item.factorSource === 'real_fundamentals'
                                    ? t('quantFactorReal')
                                    : t('quantFactorFallback')}
                                </Badge>
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                            <MaskedValue forceMask={privacyBlur} value={ledgerText(item.name)} />
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div
                            className="font-mono text-[14px] font-semibold tabular-nums"
                            style={{
                              color:
                                item.score >= 70
                                  ? 'var(--status-ok)'
                                  : item.score >= 50
                                    ? 'var(--accent)'
                                    : 'var(--ink-secondary)'
                            }}
                          >
                            {item.score}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[10.5px] tabular-nums"
                            style={{ color: pnlColor(item.metrics.return20dBps) }}
                          >
                            20D {formatBpsPct(locale, item.metrics.return20dBps, true)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1 font-mono text-[10.5px] tabular-nums">
                            <Badge tone="neutral">
                              {t('entryDialogs:dossier.indMaTrend')} {item.factorScores.trendScore}
                            </Badge>
                            <Badge tone="neutral">
                              {t('overview:analytics.volatility')} {item.factorScores.volatilityScore}
                            </Badge>
                            <Badge tone="neutral">
                              {t('entryDialogs:dossier.indBias5')} {item.factorScores.pullbackScore}
                            </Badge>
                            <Badge tone="neutral">
                              {t('entryDialogs:dossier.indVolRatio')} {item.factorScores.liquidityScore}
                            </Badge>
                            <Badge tone="neutral">
                              {t('holdings:event.DIVIDEND')} {item.factorScores.incomeOrYieldScore}
                            </Badge>
                          </div>
                          {item.fundamentalHighlights && item.fundamentalHighlights.length > 0 ? (
                            <div
                              data-testid={`quant-fundamental-highlights-${item.symbol}`}
                              className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[10.5px] tabular-nums"
                            >
                              {item.fundamentalHighlights.map((highlight, hIdx) => (
                                <Badge key={`fh-${hIdx}`} tone="accent">
                                  <MaskedValue forceMask={privacyBlur} value={highlight} />
                                </Badge>
                              ))}
                            </div>
                          ) : null}
                        </td>
                        <td className="max-w-[380px] px-3 py-2.5 align-top">
                          {(() => {
                            const selectedEvidence: ScreeningEvidenceItem[] =
                              item.whySelectedEvidence && item.whySelectedEvidence.length > 0
                                ? item.whySelectedEvidence
                                : item.whySelected.map((reason, idx) => ({
                                    code: `legacy_selected_${idx}`,
                                    text: reason,
                                    source:
                                      item.factorSource === 'real_fundamentals'
                                        ? 'fundamentals_snapshot'
                                        : 'factor_model',
                                    evidenceKind:
                                      item.factorSource === 'real_fundamentals'
                                        ? 'observed'
                                        : 'inferred'
                                  }))
                            const nowEvidence: ScreeningEvidenceItem[] =
                              item.whyNowEvidence && item.whyNowEvidence.length > 0
                                ? item.whyNowEvidence
                                : [
                                    {
                                      code: 'why_now_awaiting_evidence',
                                      text: t('quantWhyNowAwaitingFallback', {
                                        defaultValue:
                                          'No recent 5-20D breakout, volume thrust, or catalyst observed; awaiting fresh trigger.'
                                      }),
                                      source: 'honesty_guard',
                                      evidenceKind: 'unknown'
                                    }
                                  ]
                            return (
                              <div className="flex flex-col gap-2">
                                <div
                                  data-testid={`screener-why-selected-${item.symbol}`}
                                  className="rounded-[5px] border px-2.5 py-1.5"
                                  style={{
                                    borderColor: 'var(--border-hairline)',
                                    backgroundColor: 'var(--bg-subtle)'
                                  }}
                                >
                                  <div
                                    className="mb-1 text-[10px] font-semibold uppercase tracking-[0.04em]"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    {t('quantWhySelectedTitle', { defaultValue: 'Why Selected' })}
                                  </div>
                                  {renderEvidenceList(selectedEvidence)}
                                </div>
                                <div
                                  data-testid={`screener-why-now-${item.symbol}`}
                                  className="rounded-[5px] border px-2.5 py-1.5"
                                  style={{
                                    borderColor: 'var(--border-hairline)',
                                    backgroundColor: 'var(--bg-surface)'
                                  }}
                                >
                                  <div
                                    className="mb-1 text-[10px] font-semibold uppercase tracking-[0.04em]"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    {t('quantWhyNowTitle', { defaultValue: 'Why Now' })}
                                  </div>
                                  {renderEvidenceList(nowEvidence)}
                                </div>
                                {item.whyCaution.length > 0 ? (
                                  <div className="flex flex-wrap gap-1">
                                    {item.whyCaution.map((warn, idx) => (
                                      <Badge key={`caut-${idx}`} tone="warn">
                                        <MaskedValue forceMask={privacyBlur} value={warn} />
                                      </Badge>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            )
                          })()}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            data-testid={`quant-open-dossier-${item.symbol}`}
                            onClick={() =>
                              void openInstrumentDossier({ symbol: item.symbol, market: item.market })
                            }
                            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                          >
                            <span>{t('quantOpenDossier')}</span>
                            <ArrowUpRight size={12} strokeWidth={1.85} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      ) : null}

      {/* SUB-TAB 1B: 5-TIER CONTROLLED SCREENING FUNNEL */}
      {subTab === 'funnel' ? (
        <div className="flex flex-col gap-3.5" data-testid="screening-funnel-panel">
          {/* Tier Selector Checkboxes, US Sector Filter & Run CTA */}
          <div className="fv-panel flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                className="flex flex-wrap items-center gap-2"
                data-testid="funnel-tier-selectors"
              >
                {SCREENING_FUNNEL_TIERS.map((tier) => {
                  const checked = selectedTiers.includes(tier)
                  return (
                    <label
                      key={tier}
                      htmlFor={`funnel-tier-input-${tier}`}
                      className="flex cursor-pointer items-center gap-1.5 rounded-[5px] border px-2.5 py-1 text-[12px] font-medium select-none transition-colors"
                      style={{
                        borderColor: checked ? 'var(--accent-border)' : 'var(--border-hairline)',
                        backgroundColor: checked ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        color: checked ? 'var(--accent)' : 'var(--ink-secondary)'
                      }}
                    >
                      <input
                        id={`funnel-tier-input-${tier}`}
                        type="checkbox"
                        data-testid={`funnel-tier-${tier}`}
                        checked={checked}
                        onChange={() => handleToggleTier(tier)}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                      <span>{funnelTierLabel(tier)}</span>
                    </label>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="quant-funnel-us-sector"
                    className="text-[11.5px] font-medium whitespace-nowrap"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {t('funnelUsSectorLabel')}
                  </label>
                  <select
                    id="quant-funnel-us-sector"
                    data-testid="funnel-us-sector-select"
                    value={usSector}
                    onChange={(e) => setUsSector(e.target.value as UsSectorPresetId)}
                    className="fv-input !h-7 min-w-[168px] !py-0 !text-[12px]"
                  >
                    {US_SECTOR_PRESETS.map((preset) => (
                      <option key={preset} value={preset}>
                        {usSectorLabel(preset)}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  data-testid="funnel-prewarm-btn"
                  disabled={funnelPrewarmState.loading || loadingScreeningFunnel}
                  onClick={() => void handlePrewarmFunnelUniverse()}
                  className="fv-btn !h-7 !text-[12px]"
                >
                  <Download
                    size={12.5}
                    strokeWidth={1.9}
                    className={funnelPrewarmState.loading ? 'fv-spin' : ''}
                  />
                  <span>
                    {funnelPrewarmState.loading ? t('funnelPrewarming') : t('funnelPrewarmBtn')}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="funnel-run-btn"
                  disabled={loadingScreeningFunnel || funnelPrewarmState.loading}
                  onClick={() => void handleRunScreeningFunnel()}
                  className="fv-btn fv-btn-primary !h-7 !text-[12px]"
                >
                  <Play size={12.5} strokeWidth={1.9} />
                  <span>{loadingScreeningFunnel ? t('quantRunning') : t('funnelRunBtn')}</span>
                </button>
              </div>
            </div>

            {funnelPrewarmState.lastResult || funnelPrewarmState.error ? (
              <div
                data-testid="funnel-prewarm-summary"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[5px] border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: funnelPrewarmState.error
                    ? 'var(--status-danger-soft)'
                    : funnelPrewarmState.lastResult?.offlineAborted
                      ? 'var(--status-warn-soft)'
                      : 'var(--status-ok-soft)',
                  borderColor: funnelPrewarmState.error
                    ? 'var(--status-danger-border)'
                    : funnelPrewarmState.lastResult?.offlineAborted
                      ? 'var(--status-warn-border)'
                      : 'var(--status-ok-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                {funnelPrewarmState.error ? (
                  <span style={{ color: 'var(--status-danger)' }}>{funnelPrewarmState.error}</span>
                ) : funnelPrewarmState.lastResult ? (
                  <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                    <span>
                      {t('funnelPrewarmSummary', {
                        synced: funnelPrewarmState.lastResult.syncedCount,
                        cached: funnelPrewarmState.lastResult.alreadyCachedCount,
                        failed: funnelPrewarmState.lastResult.failedCount
                      })}
                    </span>
                    {funnelPrewarmState.lastResult.offlineAborted ? (
                      <Badge tone="warn">{t('funnelPrewarmOffline')}</Badge>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Transparent Local K-Line Coverage Bar & Degraded Notes */}
          {screeningFunnelResult ? (
            <section
              data-testid="funnel-coverage-bar"
              className="fv-panel flex flex-col gap-2 px-4 py-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {t('funnelCoverageNote')}
                  </span>
                  <span
                    data-testid="funnel-coverage-ratio"
                    className="font-mono font-semibold tabular-nums"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {screeningFunnelResult.coveredWithBarsCount} /{' '}
                    {screeningFunnelResult.totalUniverseCount}
                  </span>
                  <span data-testid="funnel-coverage-pct">
                    <Badge
                      tone={
                        screeningFunnelResult.coveragePct >= 75
                          ? 'ok'
                          : screeningFunnelResult.coveragePct >= 40
                            ? 'accent'
                            : 'warn'
                      }
                    >
                      <span className="font-mono font-semibold tabular-nums">
                        {formatNumber(locale, screeningFunnelResult.coveragePct, {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1
                        })}
                        %
                      </span>
                    </Badge>
                  </span>
                  <Badge tone="neutral">{usSectorLabel(screeningFunnelResult.usSector)}</Badge>
                </div>

                {screeningFunnelResult.personalRealInvestableBaseMinor !== null ? (
                  <div
                    data-testid="funnel-investable-cash"
                    className="flex items-center gap-1.5 text-[11.5px]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    <span>{t('entryDialogs:dossier.preTradeInvestable')}</span>
                    <span
                      className="font-mono font-semibold tabular-nums"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <MaskedValue
                        value={formatMoney(
                          locale,
                          screeningFunnelResult.personalRealInvestableBaseMinor,
                          baseCurrency
                        )}
                      />
                    </span>
                  </div>
                ) : null}
              </div>

              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${Math.max(0, Math.min(100, screeningFunnelResult.coveragePct))}%`,
                    backgroundColor:
                      screeningFunnelResult.coveragePct >= 75
                        ? 'var(--status-ok)'
                        : screeningFunnelResult.coveragePct >= 40
                          ? 'var(--accent)'
                          : 'var(--status-warn)'
                  }}
                />
              </div>

              {screeningFunnelResult.degradedNotes.length > 0 ? (
                <div
                  data-testid="funnel-degraded-notes"
                  className="mt-1 flex items-start gap-2 rounded-[5px] border px-3 py-2 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-warn-soft)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <AlertTriangle
                    size={13}
                    strokeWidth={1.85}
                    className="mt-0.5 shrink-0"
                    style={{ color: 'var(--status-warn)' }}
                  />
                  <ul className="m-0 list-disc space-y-0.5 pl-4">
                    {screeningFunnelResult.degradedNotes.map((note, idx) => (
                      <li key={idx}>
                        <MaskedValue value={note} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Candidate Table */}
          {!screeningFunnelResult || screeningFunnelResult.candidates.length === 0 ? (
            <div
              data-testid="funnel-empty"
              className="rounded-[8px] border border-dashed px-6 py-10 text-center text-[12.5px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
            >
              {t('quantNoDataHint')}
            </div>
          ) : (
            <section
              data-testid="funnel-candidates-table"
              className="fv-panel overflow-hidden !p-0"
            >
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px] tabular-nums">
                  <thead>
                    <tr
                      className="border-b text-left text-[11px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-3 py-2 font-medium">{t('symbol')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('actionScore')}</th>
                      <th className="px-3 py-2 font-medium">{t('strategyTag')}</th>
                      <th className="px-3 py-2 font-medium">{t('funnelOverlapBadge')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('watchActions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {screeningFunnelResult.candidates.map((cand) => {
                      const watchKey = `${cand.market}:${cand.symbol.toUpperCase()}`
                      const inWatchlist =
                        watchlistKeySet.has(watchKey) || Boolean(addedWatchKeys[watchKey])
                      const isAdding = addingWatchKey === watchKey
                      const totalOverlapBps = cand.userWeightBps + cand.lookThroughOverlapBps
                      const hasOverlap = cand.userAlreadyHeld || totalOverlapBps > 0

                      return (
                        <tr
                          key={`${cand.market}:${cand.symbol}`}
                          data-testid={`funnel-row-${cand.symbol}`}
                          className="fv-table-row"
                        >
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="font-mono font-semibold tabular-nums"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {cand.symbol}
                              </span>
                              <Badge tone="neutral">{marketLabels[cand.market]}</Badge>
                              <Badge tone="accent">{funnelTierLabel(cand.tier)}</Badge>
                              {cand.sectorTag ? (
                                <Badge tone="neutral">{cand.sectorTag}</Badge>
                              ) : null}
                            </div>
                            <div
                              className="mt-0.5 text-[11.5px]"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              <MaskedValue forceMask={privacyBlur} value={ledgerText(cand.name)} />
                            </div>
                          </td>

                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <div
                              className="font-mono text-[14px] font-semibold tabular-nums"
                              style={{
                                color:
                                  cand.strategyScore >= 70
                                    ? 'var(--status-ok)'
                                    : cand.strategyScore >= 50
                                      ? 'var(--accent)'
                                      : 'var(--ink-secondary)'
                              }}
                            >
                              {cand.strategyScore}
                            </div>
                            <div
                              className="mt-0.5 font-mono text-[10.5px] tabular-nums"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {cand.rsi14 !== null ? `RSI ${cand.rsi14.toFixed(1)}` : '--'}
                              {cand.dataDate ? ` · ${cand.dataDate}` : ''}
                            </div>
                          </td>

                          <td className="max-w-[360px] px-3 py-2.5 align-top">
                            <div className="flex flex-col gap-1.5">
                              {cand.matchedStrategies.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {cand.matchedStrategies.map((stratId) => (
                                    <Badge key={stratId} tone="accent">
                                      <span className="font-mono text-[10.5px]">
                                        {stratId.replace(/_/g, ' ')}
                                      </span>
                                    </Badge>
                                  ))}
                                </div>
                              ) : null}
                              {cand.whySelectedEvidence && cand.whySelectedEvidence.length > 0 ? (
                                <div
                                  data-testid={`funnel-why-selected-${cand.symbol}`}
                                  className="rounded-[5px] border px-2 py-1"
                                  style={{
                                    borderColor: 'var(--border-hairline)',
                                    backgroundColor: 'var(--bg-subtle)'
                                  }}
                                >
                                  <div
                                    className="mb-1 text-[10px] font-semibold uppercase tracking-[0.04em]"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    {t('quantWhySelectedTitle', { defaultValue: 'Why Selected' })}
                                  </div>
                                  {renderEvidenceList(cand.whySelectedEvidence)}
                                </div>
                              ) : cand.reasons.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {cand.reasons.map((reason, idx) => (
                                    <Badge key={`r-${idx}`} tone="ok">
                                      <MaskedValue forceMask={privacyBlur} value={reason} />
                                    </Badge>
                                  ))}
                                </div>
                              ) : null}
                              {cand.whyNowEvidence && cand.whyNowEvidence.length > 0 ? (
                                <div
                                  data-testid={`funnel-why-now-${cand.symbol}`}
                                  className="rounded-[5px] border px-2 py-1"
                                  style={{
                                    borderColor: 'var(--border-hairline)',
                                    backgroundColor: 'var(--bg-surface)'
                                  }}
                                >
                                  <div
                                    className="mb-1 text-[10px] font-semibold uppercase tracking-[0.04em]"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    {t('quantWhyNowTitle', { defaultValue: 'Why Now' })}
                                  </div>
                                  {renderEvidenceList(cand.whyNowEvidence)}
                                </div>
                              ) : null}
                              {cand.cautions.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {cand.cautions.map((caution, idx) => (
                                    <Badge key={`c-${idx}`} tone="warn">
                                      <MaskedValue forceMask={privacyBlur} value={caution} />
                                    </Badge>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </td>

                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {hasOverlap ? (
                                <span data-testid={`funnel-overlap-${cand.symbol}`}>
                                  <Badge tone="accent">
                                    <span>{t('funnelOverlapBadge')}</span>
                                    <span className="font-mono font-semibold tabular-nums">
                                      <MaskedValue value={formatBpsPct(locale, totalOverlapBps)} />
                                    </span>
                                  </Badge>
                                </span>
                              ) : null}

                              {cand.lookThroughOverlapBps > 0 ? (
                                <span data-testid={`funnel-lookthrough-${cand.symbol}`}>
                                  <Badge tone="warn">
                                    <Layers size={10.5} strokeWidth={1.9} />
                                    <span>{t('sectorLookThroughTag')}</span>
                                    <span className="font-mono tabular-nums">
                                      <MaskedValue
                                        value={formatBpsPct(locale, cand.lookThroughOverlapBps)}
                                      />
                                    </span>
                                  </Badge>
                                </span>
                              ) : null}

                              {cand.userAlreadyHeld ? (
                                <Badge tone="neutral">
                                  {t('entryDialogs:dossier.holdingBadge')}
                                </Badge>
                              ) : null}

                              <span
                                data-testid={`funnel-reserve-${cand.symbol}`}
                                data-reserve-status={cand.reserveSafetyStatus}
                              >
                                <Badge tone={reserveSafetyTone(cand.reserveSafetyStatus)}>
                                  {reserveSafetyLabel(cand.reserveSafetyStatus)}
                                </Badge>
                              </span>
                            </div>
                          </td>

                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                data-testid={`funnel-add-watchlist-${cand.symbol}`}
                                disabled={inWatchlist || isAdding}
                                onClick={() => void handleAddCandidateToWatchlist(cand)}
                                className={
                                  inWatchlist
                                    ? 'fv-btn !h-7 !px-2 !text-[11.5px] opacity-75'
                                    : 'fv-btn fv-btn-primary !h-7 !px-2 !text-[11.5px]'
                                }
                              >
                                {inWatchlist ? (
                                  <>
                                    <Check size={12} strokeWidth={2} />
                                    <span>{t('entryDialogs:dossier.watchlistBadge')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Plus size={12} strokeWidth={2} />
                                    <span>{t('funnelAddWatchlist')}</span>
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                data-testid={`funnel-open-dossier-${cand.symbol}`}
                                onClick={() =>
                                  void openInstrumentDossier({
                                    symbol: cand.symbol,
                                    market: cand.market
                                  })
                                }
                                className="fv-btn !h-7 !px-2 !text-[11.5px]"
                              >
                                <span>{t('quantOpenDossier')}</span>
                                <ArrowUpRight size={12} strokeWidth={1.85} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      ) : null}

      {/* SUB-TAB 2: ETF DUAL-MOMENTUM ROTATION */}
      {subTab === 'rotation' ? (
        <div className="flex flex-col gap-3.5" data-testid="quant-rotation-panel">
          <div className="fv-panel grid grid-cols-2 gap-3 p-4 sm:grid-cols-5 sm:items-end">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quant-rot-short"
                className="text-[11.5px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('quantLookbackShort')}
              </label>
              <input
                id="quant-rot-short"
                type="number"
                min={5}
                max={120}
                value={lookbackShortDraft}
                onChange={(e) => setLookbackShortDraft(e.target.value)}
                className="fv-input font-mono tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="quant-rot-long"
                className="text-[11.5px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('quantLookbackLong')}
              </label>
              <input
                id="quant-rot-long"
                type="number"
                min={10}
                max={250}
                value={lookbackLongDraft}
                onChange={(e) => setLookbackLongDraft(e.target.value)}
                className="fv-input font-mono tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="quant-rot-topn"
                className="text-[11.5px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('quantTopN')}
              </label>
              <input
                id="quant-rot-topn"
                type="number"
                min={1}
                max={8}
                value={topNDraft}
                onChange={(e) => setTopNDraft(e.target.value)}
                className="fv-input font-mono tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="quant-rot-cost"
                className="text-[11.5px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('quantRoundTripCost')}
              </label>
              <input
                id="quant-rot-cost"
                type="number"
                min={0}
                max={500}
                value={roundTripCostDraft}
                onChange={(e) => setRoundTripCostDraft(e.target.value)}
                className="fv-input font-mono tabular-nums"
              />
            </div>

            <button
              type="button"
              data-testid="quant-run-rotation-btn"
              disabled={runningEtfRotation}
              onClick={() => void handleRunRotation()}
              className="fv-btn fv-btn-primary justify-center"
            >
              <Play size={12.5} strokeWidth={1.9} />
              <span>{runningEtfRotation ? t('quantRunning') : t('quantRunRotation')}</span>
            </button>
          </div>

          {!etfRotation ? (
            <div
              data-testid="quant-rotation-empty"
              className="rounded-[8px] border border-dashed px-6 py-10 text-center text-[12.5px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
            >
              {t('quantNoDataHint')}
            </div>
          ) : (
            <>
              {/* Regime & Turnover Summary Strip */}
              <section
                data-testid="quant-rotation-regime"
                data-regime={etfRotation.regimeMode}
                className="fv-panel flex flex-col gap-2 px-4 py-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldCheck
                      size={15}
                      strokeWidth={1.85}
                      style={{
                        color:
                          etfRotation.regimeMode === 'invested'
                            ? 'var(--status-ok)'
                            : etfRotation.regimeMode === 'defensive_cash'
                              ? 'var(--status-warn)'
                              : 'var(--ink-muted)'
                      }}
                    />
                    <Badge tone={rotationRegimeTone(etfRotation.regimeMode)}>
                      {etfRotation.regimeMode === 'invested'
                        ? t('quantRegimeInvested')
                        : etfRotation.regimeMode === 'defensive_cash'
                          ? t('quantRegimeDefensive')
                          : t('quantRegimeInsufficient')}
                    </Badge>
                    {etfRotation.recommendedSymbols.map((sym) => (
                      <Badge key={sym} tone="accent">
                        {sym}
                      </Badge>
                    ))}
                  </div>

                  <span
                    className="font-mono text-[12px] font-medium tabular-nums"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {t('quantTurnoverCost', {
                      turnover: formatBpsPct(locale, etfRotation.estimatedTurnoverBps),
                      cost: formatBpsPct(locale, etfRotation.estimatedSwitchCostBps)
                    })}
                  </span>
                </div>

                {etfRotation.netExpectedEdgeNote ? (
                  <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {etfRotation.netExpectedEdgeNote}
                  </p>
                ) : null}
              </section>

              {/* Candidate Ranking Table */}
              <section className="fv-panel overflow-hidden !p-0">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b text-left text-[11px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-3 py-2 font-medium">#</th>
                        <th className="px-3 py-2 font-medium">{t('symbol')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('quantLookbackShort')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('quantLookbackLong')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('actionScore')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('myWeight')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('weight')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('actions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {etfRotation.candidates.map((cand) => (
                        <tr
                          key={`${cand.market}:${cand.symbol}`}
                          className="fv-table-row"
                          style={{
                            backgroundColor:
                              cand.targetWeightBps > 0 ? 'var(--accent-soft)' : undefined
                          }}
                        >
                          <td
                            className="px-3 py-2 font-mono text-[11.5px] tabular-nums whitespace-nowrap"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {cand.rank}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="font-mono font-semibold tabular-nums"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {cand.symbol}
                              </span>
                              <Badge tone="neutral">{marketLabels[cand.market]}</Badge>
                              {cand.isHeld ? (
                                <Badge tone="accent">{t('entryDialogs:dossier.holdingBadge')}</Badge>
                              ) : null}
                            </div>
                            <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                              {ledgerText(cand.name)}
                            </div>
                          </td>
                          <td
                            className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap"
                            style={{ color: pnlColor(cand.shortReturnBps) }}
                          >
                            {formatBpsPct(locale, cand.shortReturnBps, true)}
                          </td>
                          <td
                            className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap"
                            style={{ color: pnlColor(cand.longReturnBps) }}
                          >
                            {formatBpsPct(locale, cand.longReturnBps, true)}
                          </td>
                          <td
                            className="px-3 py-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap"
                            style={{ color: pnlColor(cand.compositeScoreBps) }}
                          >
                            {formatBpsPct(locale, cand.compositeScoreBps, true)}
                          </td>
                          <td
                            className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {formatBpsPct(locale, cand.currentWeightBps)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                            <Badge tone={cand.targetWeightBps > 0 ? 'ok' : 'neutral'}>
                              {formatBpsPct(locale, cand.targetWeightBps)}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                void openInstrumentDossier({ symbol: cand.symbol, market: cand.market })
                              }
                              className="fv-btn !h-7 !px-2 !text-[11.5px]"
                            >
                              <span>{t('quantOpenDossier')}</span>
                              <ArrowUpRight size={12} strokeWidth={1.85} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      ) : null}

      {/* SUB-TAB 3: COST-AWARE STRATEGY BACKTEST SANDBOX */}
      {subTab === 'backtest' ? (
        <div className="flex flex-col gap-3.5" data-testid="quant-backtest-panel">
          {/* v1.7.0 Custom & Declarative Strategy Historical + 70/30 Walk-Forward Backtest */}
          <CustomStrategyBacktestSection
            mergedStrategies={mergedStrategiesList}
            commissionBps={Math.max(0, Math.min(300, Number.parseInt(commissionBpsDraft, 10) || 10))}
            slippageBps={Math.max(0, Math.min(300, Number.parseInt(slippageBpsDraft, 10) || 5))}
          />

          <div className="fv-panel flex flex-wrap items-end justify-between gap-3 p-4">
            <div className="fv-segmented flex-wrap">
              {QUANT_BACKTEST_STRATEGIES.map((stratId) => {
                const active = backtestStrategy === stratId
                return (
                  <button
                    key={stratId}
                    type="button"
                    data-backtest-strategy={stratId}
                    aria-pressed={active}
                    onClick={() => setBacktestStrategy(stratId)}
                    className="fv-segmented-btn"
                  >
                    {backtestStrategyLabel(stratId)}
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-end gap-2.5">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="quant-bt-comm"
                  className="text-[11px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('overview:analytics.commission')} (bps)
                </label>
                <input
                  id="quant-bt-comm"
                  type="number"
                  min={0}
                  max={300}
                  value={commissionBpsDraft}
                  onChange={(e) => setCommissionBpsDraft(e.target.value)}
                  className="fv-input !h-7 w-[92px] font-mono text-[12px] tabular-nums"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="quant-bt-slip"
                  className="text-[11px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('quantRoundTripCost')}
                </label>
                <input
                  id="quant-bt-slip"
                  type="number"
                  min={0}
                  max={300}
                  value={slippageBpsDraft}
                  onChange={(e) => setSlippageBpsDraft(e.target.value)}
                  className="fv-input !h-7 w-[92px] font-mono text-[12px] tabular-nums"
                />
              </div>

              <label
                htmlFor="quant-bt-walk-forward"
                className="flex cursor-pointer items-center gap-1.5 rounded-[5px] border px-2.5 py-1 text-[11.5px] font-medium select-none"
                style={{
                  borderColor: enableWalkForward ? 'var(--accent-border)' : 'var(--border-hairline)',
                  backgroundColor: enableWalkForward ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  color: enableWalkForward ? 'var(--accent)' : 'var(--ink-secondary)'
                }}
              >
                <input
                  id="quant-bt-walk-forward"
                  type="checkbox"
                  data-testid="walk-forward-toggle"
                  checked={enableWalkForward}
                  onChange={(e) => setEnableWalkForward(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                />
                <span>{t('walkForwardToggle')}</span>
              </label>

              <button
                type="button"
                data-testid="quant-run-backtest-btn"
                disabled={runningQuantBacktest}
                onClick={() => void handleRunBacktest()}
                className="fv-btn fv-btn-primary !h-7 !text-[12px]"
              >
                <Play size={12.5} strokeWidth={1.9} />
                <span>{runningQuantBacktest ? t('quantRunning') : t('quantRunBacktest')}</span>
              </button>
            </div>
          </div>

          {!quantBacktest || quantBacktest.equityCurve.length === 0 ? (
            <div
              data-testid="quant-backtest-empty"
              className="rounded-[8px] border border-dashed px-6 py-10 text-center text-[12.5px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
            >
              {t('quantNoDataHint')}
            </div>
          ) : (
            <>
              {/* 6-KPI Metric Strip */}
              <section
                data-testid="quant-backtest-kpis"
                className="fv-panel overflow-hidden !p-0"
              >
                <div
                  className="grid grid-cols-2 divide-y sm:grid-cols-3 lg:grid-cols-6 lg:divide-x lg:divide-y-0"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div className="px-3.5 py-3">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtTotalReturn')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: pnlColor(quantBacktest.totalReturnBps) }}
                    >
                      {formatBpsPct(locale, quantBacktest.totalReturnBps, true)}
                    </div>
                  </div>

                  <div className="px-3.5 py-3">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtCagr')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: pnlColor(quantBacktest.cagrBps) }}
                    >
                      {formatBpsPct(locale, quantBacktest.cagrBps, true)}
                    </div>
                  </div>

                  <div className="px-3.5 py-3">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtExcess')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: pnlColor(quantBacktest.excessReturnBps) }}
                    >
                      {formatBpsPct(locale, quantBacktest.excessReturnBps, true)}
                    </div>
                  </div>

                  <div className="px-3.5 py-3">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtMaxDd')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--status-danger)' }}
                    >
                      {formatDrawdownBps(locale, quantBacktest.maxDrawdownBps)}
                    </div>
                  </div>

                  <div className="px-3.5 py-3">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtSharpe')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {quantBacktest.sharpeRatio !== null
                        ? formatNumber(locale, quantBacktest.sharpeRatio, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })
                        : '--'}
                    </div>
                  </div>

                  <div className="px-3.5 py-3">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtTradesCost')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {quantBacktest.tradeCount} / {formatBpsPct(locale, quantBacktest.totalCostBps)}
                    </div>
                  </div>
                </div>
              </section>

              {/* Inline SVG Equity Curve vs Benchmark Chart */}
              {equityGeometry ? (
                <section className="fv-panel overflow-hidden !p-0">
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-[12px]"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
                  >
                    <div className="flex items-center gap-2">
                      <Activity size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {backtestStrategyLabel(quantBacktest.strategyId)}
                      </span>
                      {quantBacktest.startDate && quantBacktest.endDate ? (
                        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          {formatDate(locale, quantBacktest.startDate)} →{' '}
                          {formatDate(locale, quantBacktest.endDate)}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-3 text-[11px]">
                      <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--chart-primary)' }}>
                        <span
                          className="inline-block h-0.5 w-3.5"
                          style={{ backgroundColor: 'var(--chart-primary)' }}
                        />
                        <span>{t('quantSubBacktest')}</span>
                      </span>
                      {equityGeometry.benchmarkPath ? (
                        <span
                          className="inline-flex items-center gap-1.5"
                          style={{ color: 'var(--chart-benchmark)' }}
                        >
                          <span
                            className="inline-block h-0.5 w-3.5 border-t border-dashed"
                            style={{ borderColor: 'var(--chart-benchmark)' }}
                          />
                          <span>{t('quantBtExcess')}</span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="px-3 py-2" style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <svg
                      viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
                      data-testid="quant-backtest-svg"
                      role="img"
                      aria-label={t('quantSubBacktest')}
                      className="block h-auto w-full select-none"
                    >
                      {/* Horizontal Grid & Right NAV Axis */}
                      {equityGeometry.yTicks.map((tick, idx) => (
                        <g key={`bt-grid-${idx}`}>
                          <line
                            x1={PAD_LEFT}
                            x2={SVG_WIDTH - PAD_RIGHT}
                            y1={tick.y}
                            y2={tick.y}
                            stroke="var(--border-hairline)"
                            strokeWidth={1}
                          />
                          <text
                            x={SVG_WIDTH - 8}
                            y={tick.y + 3.5}
                            textAnchor="end"
                            fill="var(--ink-muted)"
                            fontSize={10.5}
                            fontFamily="var(--font-mono)"
                          >
                            {tick.nav.toFixed(2)}
                          </text>
                        </g>
                      ))}

                      {/* 1.00 Baseline */}
                      <line
                        x1={PAD_LEFT}
                        x2={SVG_WIDTH - PAD_RIGHT}
                        y1={equityGeometry.baselineY}
                        y2={equityGeometry.baselineY}
                        stroke="var(--border-strong)"
                        strokeWidth={1}
                        strokeDasharray="3 3"
                      />

                      {/* Benchmark Curve */}
                      {equityGeometry.benchmarkPath ? (
                        <path
                          data-backtest-series="benchmark"
                          d={equityGeometry.benchmarkPath}
                          fill="none"
                          stroke="var(--chart-benchmark)"
                          strokeWidth={1.5}
                          strokeDasharray="4 3"
                          strokeLinejoin="round"
                        />
                      ) : null}

                      {/* Strategy Equity Curve */}
                      {equityGeometry.strategyPath ? (
                        <path
                          data-backtest-series="strategy"
                          d={equityGeometry.strategyPath}
                          fill="none"
                          stroke="var(--chart-primary)"
                          strokeWidth={2}
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      ) : null}

                      {/* X-Axis Dates */}
                      {equityGeometry.xTicks.map((xt, idx) => (
                        <text
                          key={`bt-x-${idx}`}
                          x={xt.x}
                          y={SVG_HEIGHT - 8}
                          textAnchor="middle"
                          fill="var(--ink-muted)"
                          fontSize={10}
                          fontFamily="var(--font-mono)"
                        >
                          {xt.label}
                        </text>
                      ))}
                    </svg>
                  </div>
                </section>
              ) : null}

              {/* Walk-Forward Out-of-Sample (70/30) Robustness Card */}
              {quantBacktest.walkForward ? (
                <section
                  data-testid="walk-forward-card"
                  className="fv-panel overflow-hidden !p-0"
                >
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-chrome)'
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <GitCompareArrows
                        size={14}
                        strokeWidth={1.85}
                        style={{ color: 'var(--accent)' }}
                      />
                      <span
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {t('walkForwardTitle')}
                      </span>
                      <span data-testid="walk-forward-split-date">
                        <Badge tone="neutral">
                          <span className="font-mono tabular-nums">
                            70/30 · {quantBacktest.walkForward.splitDate}
                          </span>
                        </Badge>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {quantBacktest.walkForward.degradationRatio !== null &&
                      Number.isFinite(quantBacktest.walkForward.degradationRatio) ? (
                        <Badge tone="neutral">
                          <span className="font-mono tabular-nums">
                            OOS/IS{' '}
                            {formatNumber(locale, quantBacktest.walkForward.degradationRatio, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2
                            })}
                            x
                          </span>
                        </Badge>
                      ) : null}
                      <span
                        data-testid="walk-forward-verdict"
                        data-verdict={quantBacktest.walkForward.robustnessVerdict}
                      >
                        <Badge
                          tone={walkForwardVerdictTone(
                            quantBacktest.walkForward.robustnessVerdict
                          )}
                        >
                          {walkForwardVerdictLabel(quantBacktest.walkForward.robustnessVerdict)}
                        </Badge>
                      </span>
                    </div>
                  </div>

                  <div
                    className="grid grid-cols-1 divide-y md:grid-cols-2 md:divide-x md:divide-y-0"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    {/* In-Sample (70%) */}
                    <div
                      data-testid="walk-forward-in-sample"
                      className="flex flex-col gap-2 px-4 py-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-[12px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {t('walkForwardInSample')}
                        </span>
                        <Badge tone="neutral">
                          <span className="font-mono tabular-nums">70%</span>
                        </Badge>
                      </div>

                      <div className="grid grid-cols-2 gap-3 pt-1">
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtTotalReturn')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums"
                            style={{
                              color: pnlColor(quantBacktest.walkForward.inSampleReturnBps)
                            }}
                          >
                            {formatBpsPct(
                              locale,
                              quantBacktest.walkForward.inSampleReturnBps,
                              true
                            )}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtSharpe')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {quantBacktest.walkForward.inSampleSharpe !== null
                              ? formatNumber(locale, quantBacktest.walkForward.inSampleSharpe, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2
                                })
                              : '--'}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Out-of-Sample (30%) */}
                    <div
                      data-testid="walk-forward-out-sample"
                      className="flex flex-col gap-2 px-4 py-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-[12px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {t('walkForwardOutSample')}
                        </span>
                        <Badge tone="accent">
                          <span className="font-mono tabular-nums">30%</span>
                        </Badge>
                      </div>

                      <div className="grid grid-cols-3 gap-3 pt-1">
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtTotalReturn')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums"
                            style={{
                              color: pnlColor(quantBacktest.walkForward.outOfSampleReturnBps)
                            }}
                          >
                            {formatBpsPct(
                              locale,
                              quantBacktest.walkForward.outOfSampleReturnBps,
                              true
                            )}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtSharpe')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {quantBacktest.walkForward.outOfSampleSharpe !== null
                              ? formatNumber(locale, quantBacktest.walkForward.outOfSampleSharpe, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2
                                })
                              : '--'}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtMaxDd')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums"
                            style={{ color: 'var(--status-danger)' }}
                          >
                            {formatDrawdownBps(
                              locale,
                              quantBacktest.walkForward.outOfSampleMaxDrawdownBps
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              ) : null}

              {/* 3x3 Parameter Stability Heatmap Grid */}
              {quantBacktest.parameterStability.length > 0 ? (
                <section
                  data-testid="quant-stability-heatmap"
                  className="fv-panel overflow-hidden !p-0"
                >
                  <div
                    className="border-b px-4 py-2.5 text-[12.5px] font-semibold"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-chrome)',
                      color: 'var(--ink-primary)'
                    }}
                  >
                    {t('quantBtStability')}
                  </div>

                  <div className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-3">
                    {quantBacktest.parameterStability.map((cell, idx) => {
                      const style = stabilityCellStyle(cell)
                      return (
                        <div
                          key={`${cell.paramLabel}-${idx}`}
                          data-stability-cell={cell.paramLabel}
                          className="rounded-[6px] border px-3 py-2.5"
                          style={{
                            backgroundColor: style.bg,
                            borderColor: style.border
                          }}
                        >
                          <div
                            className="font-mono text-[11.5px] font-semibold tabular-nums"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {cell.paramLabel}
                          </div>
                          <div className="mt-1.5 flex items-baseline justify-between gap-2 font-mono text-[12px] tabular-nums">
                            <span style={{ color: 'var(--ink-secondary)' }}>{t('quantBtCagr')}</span>
                            <span className="font-semibold" style={{ color: style.accent }}>
                              {formatBpsPct(locale, cell.cagrBps, true)}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-baseline justify-between gap-2 font-mono text-[11px] tabular-nums">
                            <span style={{ color: 'var(--ink-muted)' }}>{t('quantBtSharpe')}</span>
                            <span style={{ color: 'var(--ink-primary)' }}>
                              {cell.sharpeRatio !== null ? cell.sharpeRatio.toFixed(2) : '--'}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-baseline justify-between gap-2 font-mono text-[11px] tabular-nums">
                            <span style={{ color: 'var(--ink-muted)' }}>{t('quantBtMaxDd')}</span>
                            <span style={{ color: 'var(--ink-secondary)' }}>
                              {formatDrawdownBps(locale, cell.maxDrawdownBps)}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </section>
              ) : null}

              {/* Disclaimer */}
              <div
                className="flex items-start gap-2 rounded-[6px] border px-3.5 py-2.5 text-[11.5px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)'
                }}
              >
                <AlertTriangle size={13.5} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                <span>{quantBacktest.disclaimer || t('quantBtDisclaimer')}</span>
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* COLLAPSIBLE CUSTOM DECLARATIVE STRATEGY LIBRARY (JSON / YAML) */}
      <section
        data-testid="custom-strategies-section"
        className="fv-panel overflow-hidden !p-0"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Code2 size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h3
              className="m-0 text-[13px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('customStratTitle')}
            </h3>
            <Badge tone="neutral">
              {t('customStratSummary', {
                builtin: builtinStratCount,
                custom: customStratCount
              })}
            </Badge>
          </div>

          <button
            type="button"
            data-testid="custom-strategies-toggle"
            aria-expanded={customStratOpen}
            onClick={() => setCustomStratOpen((v) => !v)}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            {customStratOpen ? (
              <ChevronUp size={13} strokeWidth={1.9} />
            ) : (
              <ChevronDown size={13} strokeWidth={1.9} />
            )}
            <span>
              {customStratOpen
                ? t('customStratToggleCollapse')
                : t('customStratToggleExpand')}
            </span>
          </button>
        </div>

        {customStratOpen ? (
          <div data-testid="custom-strategies-panel" className="space-y-4 p-4">
            {/* Toolbar: Export JSON / YAML & Insert Sample */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="custom-strat-export-json-btn"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExportCustomStrategies('json')}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Copy size={12} strokeWidth={1.85} />
                  <span>{t('customStratExportJson')}</span>
                </button>
                <button
                  type="button"
                  data-testid="custom-strat-export-yaml-btn"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExportCustomStrategies('yaml')}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Copy size={12} strokeWidth={1.85} />
                  <span>{t('customStratExportYaml')}</span>
                </button>
              </div>

              <button
                type="button"
                data-testid="custom-strat-sample-btn"
                onClick={() => {
                  setImportSubmitError(null)
                  setImportRawText(SAMPLE_CUSTOM_STRATEGY_YAML)
                }}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <FileCode2 size={12.5} strokeWidth={1.85} />
                <span>{t('customStratInsertSample')}</span>
              </button>
            </div>

            {/* Built-in (22) + Custom Strategies Registry Grid */}
            <div
              data-testid="custom-strategies-list"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              {mergedStrategiesList.map((strat) => {
                const isCustom = strat.source === 'custom'
                const displayName = locale === 'en' ? strat.nameEn : strat.nameZh
                const displayDesc = locale === 'en' ? strat.descriptionEn : strat.descriptionZh
                return (
                  <div
                    key={strat.strategyId}
                    data-testid={`strategy-lib-item-${strat.strategyId}`}
                    data-strategy-source={strat.source}
                    className="flex flex-col gap-1.5 rounded-[6px] border px-3 py-2.5 text-[11.5px]"
                    style={{
                      backgroundColor: isCustom ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: isCustom ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {displayName}
                          </span>
                          <Badge tone={isCustom ? 'accent' : 'neutral'}>
                            {isCustom
                              ? t('customStratBadgeCustom')
                              : t('customStratBadgeBuiltin')}
                          </Badge>
                          <Badge tone="neutral">{strategyCategoryLabel(strat.category)}</Badge>
                        </div>
                        <div
                          className="mt-0.5 font-mono text-[10.5px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {strat.strategyId}
                        </div>
                      </div>

                      {isCustom ? (
                        <button
                          type="button"
                          data-testid={`custom-strat-delete-${strat.strategyId}`}
                          disabled={deletingStrategyId === strat.strategyId}
                          onClick={() => void handleDeleteCustomStrategy(strat.strategyId)}
                          className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11px]"
                        >
                          <Trash2 size={11} strokeWidth={1.9} />
                          <span>{t('customStratDeleteBtn')}</span>
                        </button>
                      ) : null}
                    </div>

                    <p
                      className="m-0 text-[11.5px] leading-snug"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {displayDesc}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                      <Badge tone="neutral">
                        {t('customStratMinBars', { count: strat.minBars })}
                      </Badge>
                      {strat.requiresFundamentals ? (
                        <Badge tone="ok">{t('customStratNeedsFund')}</Badge>
                      ) : null}
                      {strat.rules && strat.rules.length > 0 ? (
                        <Badge tone="neutral">
                          {t('customStratRulesCount', { count: strat.rules.length })}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Round 7 Opt-In Agent Natural-Language Strategy DSL Generator */}
            {agentDslGeneratorEnabled ? (
              <div
                data-testid="quant-agent-dsl-panel"
                className="flex flex-col gap-2 rounded-[6px] border p-3"
                style={{
                  borderColor: 'var(--accent-border)',
                  backgroundColor: 'var(--accent-soft)'
                }}
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
                  <Sparkles size={13} strokeWidth={1.9} />
                  <span>{t('v1:r7.agentEnhancements.dslGeneratorTitle')}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    data-testid="quant-agent-dsl-input"
                    value={dslPrompt}
                    onChange={(e) => setDslPrompt(e.target.value)}
                    placeholder={t('v1:r7.agentEnhancements.dslGeneratorPlaceholder')}
                    className="fv-input !h-8 min-w-[240px] flex-1 !text-[12px]"
                  />
                  <button
                    type="button"
                    data-testid="quant-agent-dsl-generate-btn"
                    disabled={generatingDsl || !dslPrompt.trim()}
                    onClick={() => void handleGenerateCustomStrategyDsl()}
                    className="fv-btn fv-btn-primary !h-8 !px-3 !text-[12px]"
                  >
                    <Sparkles size={12.5} />
                    <span>
                      {generatingDsl
                        ? t('v1:r7.agentEnhancements.dslGenerating')
                        : t('v1:r7.agentEnhancements.dslGenerateBtn')}
                    </span>
                  </button>
                </div>
                {dslExplanation ? (
                  <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    {dslExplanation}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* JSON / YAML Import Area with Instant Validation */}
            <div
              className="space-y-2.5 rounded-[6px] border p-3.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)'
              }}
            >
              <textarea
                aria-label={t('customStratImportBtn')}
                data-testid="custom-strat-import-textarea"
                rows={6}
                spellCheck={false}
                value={importRawText}
                onChange={(e) => {
                  setImportSubmitError(null)
                  setImportRawText(e.target.value)
                }}
                placeholder={t('customStratPlaceholder')}
                className="w-full rounded-[6px] border p-2.5 font-mono text-[11.5px] leading-[1.45] outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor:
                    (liveImportValidation && !liveImportValidation.ok) || importSubmitError
                      ? 'var(--status-danger-border)'
                      : 'var(--border-strong)',
                  color: 'var(--ink-primary)'
                }}
              />

              {(liveImportValidation && !liveImportValidation.ok) || importSubmitError ? (
                <div
                  role="alert"
                  data-testid="custom-strat-validation-errors"
                  className="space-y-1 rounded-[5px] border px-3 py-2 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle size={12.5} strokeWidth={1.9} />
                    <span>{t('customStratValidationTitle')}</span>
                  </div>
                  <ul className="m-0 list-disc space-y-0.5 pl-4 font-mono text-[11px]">
                    {liveImportValidation && !liveImportValidation.ok
                      ? liveImportValidation.errors.map((err, idx) => <li key={idx}>{err}</li>)
                      : importSubmitError
                        ? [importSubmitError].map((err, idx) => <li key={idx}>{err}</li>)
                        : null}
                  </ul>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-[12px]">
                  <input
                    type="checkbox"
                    data-testid="custom-strat-replace-checkbox"
                    checked={replaceExistingCustom}
                    onChange={(e) => setReplaceExistingCustom(e.target.checked)}
                  />
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    {t('customStratReplaceExisting')}
                  </span>
                </label>

                <button
                  type="button"
                  data-testid="custom-strat-import-btn"
                  disabled={
                    importingCustomStrat ||
                    !importRawText.trim() ||
                    Boolean(liveImportValidation && !liveImportValidation.ok)
                  }
                  onClick={() => void handleImportCustomStrategies()}
                  className="fv-btn fv-btn-primary !h-7 !px-3 !text-[12px]"
                >
                  <Upload size={12.5} strokeWidth={1.9} />
                  <span>
                    {importingCustomStrat
                      ? t('customStratImporting')
                      : t('customStratImportBtn')}
                  </span>
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  )
}
