import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Compass, Edit3, Grid2x2, Layers, Search } from 'lucide-react'
import { MAX_OVERLAP_COMPARE_FUNDS } from '@shared/engine/fundDiscoveryEngine'
import { computeSameIndexFullOverlap } from '@shared/engine/indexEquivalence'
import type { CurrencyCode } from '@shared/types/domain'
import { formatMoney } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export type HoldingChangeTag = 'new' | 'increased' | 'decreased' | 'unchanged' | 'exited'
export type FundDiscoverySubTab = 'disclosures' | 'overlap' | 'discovery'

export interface FundDisclosureHoldingItem {
  symbol: string
  name: string
  weightBps: number
  liveChangeBps?: number | null
  sector?: string
}

export interface FundWithDisclosures {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  disclosureDate: string
  holdingValueMinor?: number
  currency?: CurrencyCode
  themes?: readonly string[]
  holdings: readonly FundDisclosureHoldingItem[]
  previousHoldings?: readonly FundDisclosureHoldingItem[]
}

export interface ManualFundDisclosureOverride {
  fundCode: string
  disclosureDate: string
  holdings: FundDisclosureHoldingItem[]
  source: 'user_calibrated'
}

export interface FundOverlapAndDiscoveryPanelProps {
  funds: readonly FundWithDisclosures[]
  privacyBlur: boolean
  onSelectFund?: (fundCode: string) => void
  initialTab?: FundDiscoverySubTab
  onSaveManualDisclosure?: (override: ManualFundDisclosureOverride) => void
}

const MANUAL_DISCLOSURE_STORAGE_KEY = 'gildstep.manualFundDisclosures.v1'

function loadLocalManualDisclosures(): Record<string, ManualFundDisclosureOverride> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(MANUAL_DISCLOSURE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, ManualFundDisclosureOverride>)
      : {}
  } catch {
    return {}
  }
}

export function parseManualHoldingsText(raw: string): FundDisclosureHoldingItem[] {
  const out: FundDisclosureHoldingItem[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/[,，\t]+/).map((p) => p.trim())
    if (parts.length < 2) continue
    const symbol = parts[0].toUpperCase()
    const rawWeight = parts.length >= 3 ? parts[2] : parts[1]
    const name = parts.length >= 3 ? parts[1] : symbol
    const pct = Number.parseFloat(rawWeight.replace('%', ''))
    if (!symbol || !Number.isFinite(pct) || pct <= 0 || pct > 100) continue
    out.push({
      symbol,
      name: name || symbol,
      weightBps: Math.round(pct * 100)
    })
  }
  return out
}

interface DiffRow {
  symbol: string
  name: string
  currentWeightBps: number
  previousWeightBps: number
  deltaWeightBps: number
  changeTag: HoldingChangeTag
  liveChangeBps: number | null
}

interface SharedStock {
  symbol: string
  name: string
  weightABps: number
  weightBBps: number
  minWeightBps: number
}

interface OverlapPair {
  fundCodeA: string
  fundNameA: string
  fundCodeB: string
  fundNameB: string
  overlapBps: number
  sharedStocks: SharedStock[]
  coverageNoticeBps: number
  matchedIndexKey?: string
  matchedIndexNameZh?: string
  matchedIndexNameEn?: string
  isFullIndexMatch?: boolean
}

interface PublicCatalogEntry {
  fundCode: string
  fundName: string
  themes: readonly string[]
  oneYearReturnBps: number
  holdings: readonly FundDisclosureHoldingItem[]
}

const DISCOVERY_THEMES = [
  'all',
  'ai_tech',
  'nasdaq_us',
  'sp500_core',
  'china_tech',
  'semiconductor',
  'high_dividend',
  'gold_commodity',
  'healthcare'
] as const

const PUBLIC_DISCOVERY_CATALOG: readonly PublicCatalogEntry[] = [
  {
    fundCode: '270042',
    fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
    themes: ['nasdaq_us', 'ai_tech'],
    oneYearReturnBps: 2940,
    holdings: [
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 890 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 840 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 810 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 560 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 520 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 490 }
    ]
  },
  {
    fundCode: '050025',
    fundName: 'Bosera S&P 500 ETF Feeder (QDII) A',
    themes: ['sp500_core'],
    oneYearReturnBps: 2510,
    holdings: [
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 710 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 660 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 640 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 380 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 260 },
      { symbol: 'LLY', name: 'Eli Lilly & Co.', weightBps: 155 }
    ]
  },
  {
    fundCode: '161128',
    fundName: 'E Fund S&P Info Tech Index (QDII-LOF) A',
    themes: ['ai_tech', 'semiconductor'],
    oneYearReturnBps: 3680,
    holdings: [
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 2100 },
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 2050 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 1980 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 560 },
      { symbol: 'AMD', name: 'Advanced Micro Devices', weightBps: 250 }
    ]
  },
  {
    fundCode: '016452',
    fundName: 'Southern Global Tech Select (QDII) A',
    themes: ['ai_tech', 'semiconductor'],
    oneYearReturnBps: 3180,
    holdings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 940 },
      { symbol: 'TSM', name: 'Taiwan Semiconductor ADR', weightBps: 870 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 790 },
      { symbol: 'ASML', name: 'ASML Holding NV', weightBps: 540 },
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 420 }
    ]
  },
  {
    fundCode: '006327',
    fundName: 'E Fund China Internet 50 ETF Feeder (QDII) A',
    themes: ['china_tech', 'ai_tech'],
    oneYearReturnBps: 1940,
    holdings: [
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 2850 },
      { symbol: '09988', name: 'Alibaba Group', weightBps: 2240 },
      { symbol: '03690', name: 'Meituan', weightBps: 1180 },
      { symbol: 'PDD', name: 'PDD Holdings ADR', weightBps: 940 },
      { symbol: '01810', name: 'Xiaomi Corp.', weightBps: 690 }
    ]
  },
  {
    fundCode: '513180',
    fundName: 'ChinaAMC Hang Seng Tech ETF',
    themes: ['china_tech', 'semiconductor'],
    oneYearReturnBps: 2150,
    holdings: [
      { symbol: '01810', name: 'Xiaomi Corp.', weightBps: 860 },
      { symbol: '03690', name: 'Meituan', weightBps: 840 },
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 820 },
      { symbol: '09988', name: 'Alibaba Group', weightBps: 810 },
      { symbol: '00981', name: 'SMIC', weightBps: 640 }
    ]
  },
  {
    fundCode: '512480',
    fundName: 'CPIC CSI Semiconductor ETF',
    themes: ['semiconductor', 'ai_tech'],
    oneYearReturnBps: 2890,
    holdings: [
      { symbol: '688981', name: 'SMIC (STAR)', weightBps: 1020 },
      { symbol: '688041', name: 'Hygon Information', weightBps: 960 },
      { symbol: '688256', name: 'Cambricon Technologies', weightBps: 890 },
      { symbol: '002371', name: 'NAURA Technology', weightBps: 830 }
    ]
  },
  {
    fundCode: '510880',
    fundName: 'Huatai-PineBridge SSE Dividend ETF',
    themes: ['high_dividend'],
    oneYearReturnBps: 1460,
    holdings: [
      { symbol: '601919', name: 'COSCO Shipping Holdings', weightBps: 480 },
      { symbol: '601088', name: 'China Shenhua Energy', weightBps: 410 },
      { symbol: '600036', name: 'China Merchants Bank', weightBps: 330 },
      { symbol: '600900', name: 'China Yangtze Power', weightBps: 290 }
    ]
  },
  {
    fundCode: '518880',
    fundName: 'HuaAn Gold ETF',
    themes: ['gold_commodity'],
    oneYearReturnBps: 3140,
    holdings: [{ symbol: 'AU9999', name: 'SGE Physical Gold Spot Au99.99', weightBps: 9850 }]
  },
  {
    fundCode: '512010',
    fundName: 'E Fund CSI 300 Healthcare ETF',
    themes: ['healthcare'],
    oneYearReturnBps: 740,
    holdings: [
      { symbol: '600276', name: 'Jiangsu Hengrui Pharma', weightBps: 1420 },
      { symbol: '300760', name: 'Mindray Bio-Medical', weightBps: 1280 },
      { symbol: '603259', name: 'WuXi AppTec', weightBps: 1090 }
    ]
  },
  {
    fundCode: 'SMH',
    fundName: 'VanEck Semiconductor ETF',
    themes: ['semiconductor', 'ai_tech'],
    oneYearReturnBps: 4120,
    holdings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 2040 },
      { symbol: 'TSM', name: 'Taiwan Semiconductor ADR', weightBps: 1320 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 840 },
      { symbol: 'ASML', name: 'ASML Holding NV', weightBps: 620 }
    ]
  },
  {
    fundCode: 'SCHD',
    fundName: 'Schwab US Dividend Equity ETF',
    themes: ['high_dividend', 'sp500_core'],
    oneYearReturnBps: 1640,
    holdings: [
      { symbol: 'ABBV', name: 'AbbVie Inc.', weightBps: 440 },
      { symbol: 'HD', name: 'Home Depot Inc.', weightBps: 425 },
      { symbol: 'KO', name: 'Coca-Cola Co.', weightBps: 405 }
    ]
  }
]

function normalizeKey(symbol: string): string {
  const upper = symbol.trim().toUpperCase()
  const idx = upper.indexOf('.')
  return idx > 0 ? upper.slice(0, idx) : upper
}

function formatBps(bps: number, showSign = false): string {
  const pct = bps / 100
  const prefix = showSign && pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(2)}%`
}

function computeLocalDiff(
  current: readonly FundDisclosureHoldingItem[],
  previous: readonly FundDisclosureHoldingItem[]
): DiffRow[] {
  const prevMap = new Map<string, FundDisclosureHoldingItem>()
  for (const p of previous) prevMap.set(normalizeKey(p.symbol), p)

  const seen = new Set<string>()
  const active: DiffRow[] = []
  const exited: DiffRow[] = []

  for (const cur of current) {
    const key = normalizeKey(cur.symbol)
    seen.add(key)
    const prev = prevMap.get(key)
    const curW = Math.max(0, Math.round(cur.weightBps))
    const prevW = prev ? Math.max(0, Math.round(prev.weightBps)) : 0
    const delta = curW - prevW
    let changeTag: HoldingChangeTag = 'unchanged'
    if (!prev) changeTag = 'new'
    else if (delta > 0) changeTag = 'increased'
    else if (delta < 0) changeTag = 'decreased'

    active.push({
      symbol: cur.symbol,
      name: cur.name,
      currentWeightBps: curW,
      previousWeightBps: prevW,
      deltaWeightBps: delta,
      changeTag,
      liveChangeBps: cur.liveChangeBps ?? null
    })
  }

  for (const prev of previous) {
    const key = normalizeKey(prev.symbol)
    if (seen.has(key)) continue
    const prevW = Math.max(0, Math.round(prev.weightBps))
    exited.push({
      symbol: prev.symbol,
      name: prev.name,
      currentWeightBps: 0,
      previousWeightBps: prevW,
      deltaWeightBps: -prevW,
      changeTag: 'exited',
      liveChangeBps: prev.liveChangeBps ?? null
    })
  }

  active.sort((a, b) => b.currentWeightBps - a.currentWeightBps)
  exited.sort((a, b) => b.previousWeightBps - a.previousWeightBps)
  return [...active, ...exited]
}

function computeLocalOverlap(funds: readonly FundWithDisclosures[]) {
  const matrix: Record<string, Record<string, number>> = {}
  const pairs: OverlapPair[] = []

  const maps = funds.map((f) => {
    const m = new Map<string, FundDisclosureHoldingItem>()
    let cov = 0
    for (const h of f.holdings) {
      const k = normalizeKey(h.symbol)
      const w = Math.max(0, Math.round(h.weightBps))
      cov += w
      const existing = m.get(k)
      m.set(k, existing ? { ...existing, weightBps: existing.weightBps + w } : { ...h, weightBps: w })
    }
    return { fund: f, map: m, cov: Math.min(10_000, cov) }
  })

  for (const entry of maps) {
    matrix[entry.fund.fundCode] = { [entry.fund.fundCode]: 10_000 }
  }

  for (let i = 0; i < maps.length; i += 1) {
    for (let j = i + 1; j < maps.length; j += 1) {
      const a = maps[i]
      const b = maps[j]
      const sharedStocks: SharedStock[] = []
      let overlapBps = 0
      for (const [key, itemA] of a.map.entries()) {
        const itemB = b.map.get(key)
        if (!itemB) continue
        const minWeightBps = Math.min(itemA.weightBps, itemB.weightBps)
        if (minWeightBps <= 0) continue
        overlapBps += minWeightBps
        sharedStocks.push({
          symbol: itemA.symbol,
          name: itemA.name,
          weightABps: itemA.weightBps,
          weightBBps: itemB.weightBps,
          minWeightBps
        })
      }
      sharedStocks.sort((x, y) => y.minWeightBps - x.minWeightBps)
      const fullIndexMatch = computeSameIndexFullOverlap(
        { symbol: a.fund.fundCode, name: a.fund.fundNameZh ?? a.fund.fundName },
        { symbol: b.fund.fundCode, name: b.fund.fundNameZh ?? b.fund.fundName }
      )
      const clamped = fullIndexMatch
        ? Math.min(10_000, Math.max(overlapBps, fullIndexMatch.overlapBps))
        : Math.min(10_000, overlapBps)
      matrix[a.fund.fundCode][b.fund.fundCode] = clamped
      matrix[b.fund.fundCode][a.fund.fundCode] = clamped
      pairs.push({
        fundCodeA: a.fund.fundCode,
        fundNameA: a.fund.fundName,
        fundCodeB: b.fund.fundCode,
        fundNameB: b.fund.fundName,
        overlapBps: clamped,
        sharedStocks,
        coverageNoticeBps: fullIndexMatch ? fullIndexMatch.overlapBps : Math.min(a.cov, b.cov),
        matchedIndexKey: fullIndexMatch?.indexKey,
        matchedIndexNameZh: fullIndexMatch?.indexNameZh,
        matchedIndexNameEn: fullIndexMatch?.indexNameEn,
        isFullIndexMatch: Boolean(fullIndexMatch)
      })
    }
  }

  pairs.sort((a, b) => b.overlapBps - a.overlapBps)
  return { matrix, pairs }
}

function tagTone(tag: HoldingChangeTag): BadgeTone {
  switch (tag) {
    case 'new':
      return 'accent'
    case 'increased':
      return 'pnl-up'
    case 'decreased':
      return 'pnl-down'
    case 'exited':
      return 'danger'
    case 'unchanged':
      return 'neutral'
  }
}

export function FundOverlapAndDiscoveryPanel({
  funds,
  privacyBlur,
  onSelectFund,
  initialTab = 'disclosures',
  onSaveManualDisclosure
}: FundOverlapAndDiscoveryPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const openModal = useAppStore((s) => s.openModal)
  const isEn = i18n.language === 'en'
  const resolveFundName = (f: {
    fundCode: string
    fundName: string
    fundNameZh?: string
    fundNameEn?: string
  }): string =>
    isEn
      ? (f.fundNameEn ?? t(`v1:wavec.funds.${f.fundCode}`, { defaultValue: f.fundName }))
      : (f.fundNameZh ?? t(`v1:wavec.funds.${f.fundCode}`, { defaultValue: f.fundName }))
  const [activeTab, setActiveTab] = useState<FundDiscoverySubTab>(initialTab)
  const [selectedFundCode, setSelectedFundCode] = useState<string>(
    funds[0]?.fundCode ?? ''
  )
  const [selectedTheme, setSelectedTheme] = useState<string>('all')
  const [companyQuery, setCompanyQuery] = useState<string>('')
  const [basketOpen, setBasketOpen] = useState(false)
  const [manualOverrides, setManualOverrides] = useState<
    Record<string, ManualFundDisclosureOverride>
  >(() => loadLocalManualDisclosures())
  const [calibModalOpen, setCalibModalOpen] = useState(false)
  const [calibDate, setCalibDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [calibText, setCalibText] = useState('')
  const [customCompareCodes, setCustomCompareCodes] = useState<string[]>(() =>
    funds.slice(0, 3).map((f) => f.fundCode)
  )

  const mergedFunds = useMemo(() => {
    return funds.map((f) => {
      const ov = manualOverrides[f.fundCode]
      if (!ov) return { ...f, isUserCalibrated: false }
      return {
        ...f,
        disclosureDate: ov.disclosureDate,
        holdings: ov.holdings,
        isUserCalibrated: true
      }
    })
  }, [funds, manualOverrides])

  const allComparableFunds = useMemo<FundWithDisclosures[]>(() => {
    const byCode = new Map<string, FundWithDisclosures>()
    for (const f of mergedFunds) byCode.set(f.fundCode, f)
    for (const cat of PUBLIC_DISCOVERY_CATALOG) {
      if (!byCode.has(cat.fundCode)) {
        byCode.set(cat.fundCode, {
          fundCode: cat.fundCode,
          fundName: cat.fundName,
          disclosureDate: '2026-09-30',
          holdings: cat.holdings
        })
      }
    }
    return Array.from(byCode.values())
  }, [mergedFunds])

  const activeFund = useMemo(
    () => mergedFunds.find((f) => f.fundCode === selectedFundCode) ?? mergedFunds[0] ?? null,
    [mergedFunds, selectedFundCode]
  )

  const diffRows = useMemo(() => {
    if (!activeFund) return []
    return computeLocalDiff(activeFund.holdings, activeFund.previousHoldings ?? [])
  }, [activeFund])

  const activeCoverageBps = useMemo(() => {
    if (!activeFund) return 0
    return Math.min(
      10_000,
      activeFund.holdings.reduce((sum, h) => sum + Math.max(0, h.weightBps), 0)
    )
  }, [activeFund])

  const overlapFundsTarget = useMemo(() => {
    const picked = allComparableFunds.filter((f) => customCompareCodes.includes(f.fundCode))
    if (picked.length >= 2) return picked
    return mergedFunds
  }, [allComparableFunds, customCompareCodes, mergedFunds])

  const overlapData = useMemo(() => computeLocalOverlap(overlapFundsTarget), [overlapFundsTarget])

  const multiFundIntersection = useMemo(() => {
    if (overlapFundsTarget.length < 2) return []
    const maps = overlapFundsTarget.map((f) => {
      const m = new Map<string, FundDisclosureHoldingItem>()
      for (const h of f.holdings) m.set(normalizeKey(h.symbol), h)
      return m
    })
    const first = maps[0]
    const shared: Array<{ symbol: string; name: string; minWeightBps: number }> = []
    for (const [k, item] of first.entries()) {
      let minW = item.weightBps
      let inAll = true
      for (let i = 1; i < maps.length; i += 1) {
        const other = maps[i].get(k)
        if (!other) {
          inAll = false
          break
        }
        minW = Math.min(minW, other.weightBps)
      }
      if (inAll && minW > 0) {
        shared.push({ symbol: item.symbol, name: item.name, minWeightBps: minW })
      }
    }
    return shared.sort((a, b) => b.minWeightBps - a.minWeightBps)
  }, [overlapFundsTarget])

  const openCalibrationEditor = () => {
    if (!activeFund) return
    setCalibDate(activeFund.disclosureDate || new Date().toISOString().slice(0, 10))
    setCalibText(
      activeFund.holdings
        .map((h) => `${h.symbol},${h.name},${(h.weightBps / 100).toFixed(2)}`)
        .join('\n')
    )
    setCalibModalOpen(true)
  }

  const handleSaveCalibration = () => {
    if (!activeFund) return
    const parsed = parseManualHoldingsText(calibText)
    if (parsed.length === 0) return
    const nextOverride: ManualFundDisclosureOverride = {
      fundCode: activeFund.fundCode,
      disclosureDate: calibDate || new Date().toISOString().slice(0, 10),
      holdings: parsed,
      source: 'user_calibrated'
    }
    const nextMap = { ...manualOverrides, [activeFund.fundCode]: nextOverride }
    setManualOverrides(nextMap)
    try {
      window.localStorage.setItem(MANUAL_DISCLOSURE_STORAGE_KEY, JSON.stringify(nextMap))
    } catch {
      // ignore storage errors
    }
    void window.gildstepMarket?.saveManualFundDisclosure?.({
      fundCode: activeFund.fundCode,
      fundName: activeFund.fundName,
      disclosureDate: nextOverride.disclosureDate,
      holdings: parsed.map((h) => ({
        underlyingSymbol: h.symbol,
        underlyingName: h.name,
        weightBps: h.weightBps
      }))
    })
    onSaveManualDisclosure?.(nextOverride)
    setCalibModalOpen(false)
  }

  const handleResetCalibration = () => {
    if (!activeFund) return
    const nextMap = { ...manualOverrides }
    delete nextMap[activeFund.fundCode]
    setManualOverrides(nextMap)
    try {
      window.localStorage.setItem(MANUAL_DISCLOSURE_STORAGE_KEY, JSON.stringify(nextMap))
    } catch {
      // ignore storage errors
    }
    setCalibModalOpen(false)
  }

  const toggleCustomCompareFund = (fundCode: string) => {
    setCustomCompareCodes((prev) => {
      if (prev.includes(fundCode)) {
        return prev.filter((c) => c !== fundCode)
      }
      if (prev.length >= MAX_OVERLAP_COMPARE_FUNDS) return prev
      return [...prev, fundCode]
    })
  }

  const discoveryMatches = useMemo(() => {
    const query = companyQuery.trim().toLowerCase()
    const base =
      selectedTheme === 'all'
        ? PUBLIC_DISCOVERY_CATALOG
        : PUBLIC_DISCOVERY_CATALOG.filter((f) => f.themes.includes(selectedTheme))

    if (!query) {
      return base.map((fund) => ({ fund, matchedHolding: null as FundDisclosureHoldingItem | null }))
    }

    const matched: Array<{
      fund: PublicCatalogEntry
      matchedHolding: FundDisclosureHoldingItem | null
    }> = []
    for (const fund of base) {
      const hit = fund.holdings.find(
        (h) =>
          h.symbol.toLowerCase().includes(query) ||
          h.name.toLowerCase().includes(query)
      )
      if (hit) {
        matched.push({ fund, matchedHolding: hit })
      }
    }
    matched.sort(
      (a, b) => (b.matchedHolding?.weightBps ?? 0) - (a.matchedHolding?.weightBps ?? 0)
    )
    return matched
  }, [selectedTheme, companyQuery])

  const changeTagLabel = (tag: HoldingChangeTag): string => {
    switch (tag) {
      case 'new':
        return t('v1:wavec.overlap.tagNew', { defaultValue: 'New' })
      case 'increased':
        return t('v1:wavec.overlap.tagIncreased', { defaultValue: 'Increased' })
      case 'decreased':
        return t('v1:wavec.overlap.tagDecreased', { defaultValue: 'Decreased' })
      case 'unchanged':
        return t('v1:wavec.overlap.tagUnchanged', { defaultValue: 'Unchanged' })
      case 'exited':
        return t('v1:wavec.overlap.tagExited', { defaultValue: 'Exited' })
    }
  }

  const themeLabel = (theme: string): string => {
    switch (theme) {
      case 'all':
        return t('v1:wavec.overlap.themeAll', { defaultValue: 'All Themes' })
      case 'ai_tech':
        return t('v1:wavec.overlap.themeAiTech', { defaultValue: 'AI & Tech' })
      case 'nasdaq_us':
        return t('v1:wavec.overlap.themeNasdaq', { defaultValue: 'Nasdaq 100' })
      case 'sp500_core':
        return t('v1:wavec.overlap.themeSp500', { defaultValue: 'S&P 500 Core' })
      case 'china_tech':
        return t('v1:wavec.overlap.themeChinaTech', { defaultValue: 'China Internet' })
      case 'semiconductor':
        return t('v1:wavec.overlap.themeSemiconductor', { defaultValue: 'Semiconductors' })
      case 'high_dividend':
        return t('v1:wavec.overlap.themeDividend', { defaultValue: 'High Dividend' })
      case 'gold_commodity':
        return t('v1:wavec.overlap.themeGold', { defaultValue: 'Gold' })
      case 'healthcare':
        return t('v1:wavec.overlap.themeHealthcare', { defaultValue: 'Healthcare' })
      default:
        return theme
    }
  }

  return (
    <section
      data-testid="fund-overlap-discovery-panel"
      className="fv-panel flex flex-col gap-3.5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3
            className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('v1:wavec.overlap.title', {
              defaultValue: 'Fund Disclosures, Overlap Matrix & Discovery'
            })}
          </h3>
        </div>

        <div
          role="tablist"
          aria-label={t('v1:wavec.overlap.subTabsAria', {
            defaultValue: 'Fund lookthrough sub-tabs'
          })}
          className="fv-segmented"
        >
          <button
            type="button"
            role="tab"
            data-testid="fund-subtab-disclosures"
            aria-selected={activeTab === 'disclosures'}
            data-active={activeTab === 'disclosures'}
            onClick={() => setActiveTab('disclosures')}
            className="fv-segmented-btn"
          >
            <Layers size={12} strokeWidth={1.85} />
            <span>
              {t('v1:wavec.overlap.tabDisclosures', { defaultValue: 'Top-10 Disclosures' })}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="fund-subtab-overlap"
            aria-selected={activeTab === 'overlap'}
            data-active={activeTab === 'overlap'}
            onClick={() => setActiveTab('overlap')}
            className="fv-segmented-btn"
          >
            <Grid2x2 size={12} strokeWidth={1.85} />
            <span>
              {t('v1:wavec.overlap.tabOverlap', { defaultValue: 'Overlap Matrix' })}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="fund-subtab-discovery"
            aria-selected={activeTab === 'discovery'}
            data-active={activeTab === 'discovery'}
            onClick={() => setActiveTab('discovery')}
            className="fv-segmented-btn"
          >
            <Compass size={12} strokeWidth={1.85} />
            <span>
              {t('v1:wavec.overlap.tabDiscovery', { defaultValue: 'Fund Discovery' })}
            </span>
          </button>
        </div>
      </div>

      {activeTab === 'disclosures' ? (
        <div data-testid="fund-disclosures-view" className="flex flex-col gap-3">
          {funds.length === 0 ? (
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('v1:wavec.overlap.noFunds', {
                defaultValue: 'Add a mutual fund or ETF to inspect quarterly Top-10 holdings.'
              })}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                {funds.map((f) => {
                  const selected = activeFund?.fundCode === f.fundCode
                  return (
                    <button
                      key={f.fundCode}
                      type="button"
                      data-testid={`fund-selector-${f.fundCode}`}
                      onClick={() => {
                        setSelectedFundCode(f.fundCode)
                        onSelectFund?.(f.fundCode)
                      }}
                      className={`fv-btn !h-7 px-2.5 text-[12px] ${
                        selected ? 'fv-btn-primary' : ''
                      }`}
                    >
                      <span className="font-mono-num">{f.fundCode}</span>
                      <span>{resolveFundName(f)}</span>
                    </button>
                  )
                })}
              </div>

              {activeFund ? (
                <>
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {resolveFundName(activeFund)}
                      </span>
                      <Badge tone="neutral">
                        {t('v1:wavec.overlap.disclosureMeta', {
                          defaultValue: 'Disclosed {{date}} · Top-10 {{pct}}',
                          date: activeFund.disclosureDate,
                          pct: formatBps(activeCoverageBps)
                        })}
                      </Badge>
                      {activeFund.isUserCalibrated ? (
                        <Badge tone="accent">
                          <span data-testid="fund-user-calibrated-badge">
                            {t('v1:overlapR4.userCalibratedBadge')}
                          </span>
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {typeof activeFund.holdingValueMinor === 'number' ? (
                        <div
                          className="font-mono-num tabular-nums text-[12px]"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <span>
                            {t('v1:wavec.overlap.positionLabel', { defaultValue: 'Position: ' })}
                          </span>
                          <MaskedValue
                            value={formatMoney(
                              activeFund.holdingValueMinor,
                              activeFund.currency ?? 'CNY'
                            )}
                            forceMask={privacyBlur}
                            className="font-semibold"
                          />
                        </div>
                      ) : null}
                      <button
                        type="button"
                        data-testid="fund-estimate-basket-toggle"
                        onClick={() => setBasketOpen((v) => !v)}
                        className="fv-btn !h-6 !px-2 !text-[11px]"
                      >
                        {basketOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        <span>
                          {basketOpen
                            ? t('v1:overlapR4.hideBasketBtn')
                            : t('v1:overlapR4.viewBasketBtn')}
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid="fund-manual-calib-btn"
                        onClick={openCalibrationEditor}
                        className="fv-btn !h-6 !px-2 !text-[11px]"
                      >
                        <Edit3 size={11.5} strokeWidth={1.85} />
                        <span>{t('v1:overlapR4.manualCalibBtn')}</span>
                      </button>
                    </div>
                  </div>

                  {basketOpen ? (
                    <div
                      data-testid="fund-estimate-basket-panel"
                      className="flex flex-col gap-2 rounded-[var(--radius-sm)] border px-3 py-2.5 text-[11.5px]"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div style={{ color: 'var(--ink-secondary)' }}>
                        {t('v1:overlapR4.basketSummary', { pct: formatBps(activeCoverageBps) })}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {activeFund.holdings.slice(0, 10).map((h) => (
                          <Badge key={`basket-${h.symbol}`} tone="neutral">
                            <span className="font-mono-num font-semibold">{h.symbol}</span>
                            <span>{formatBps(h.weightBps)}</span>
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {calibModalOpen ? (
                    <div
                      data-testid="fund-manual-calib-editor"
                      className="flex flex-col gap-2.5 rounded-[var(--radius-sm)] border p-3 text-[12px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--accent-border)'
                      }}
                    >
                      <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t('v1:overlapR4.manualCalibTitle')} — {activeFund.fundCode}
                      </div>
                      <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('v1:overlapR4.manualCalibHint')}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor="calib-disclosure-date" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                          {t('v1:overlapR4.manualCalibDate')}
                        </label>
                        <input
                          id="calib-disclosure-date"
                          type="date"
                          value={calibDate}
                          onChange={(e) => setCalibDate(e.target.value)}
                          className="fv-input !h-7 !w-auto font-mono-num text-[12px]"
                        />
                      </div>
                      <textarea
                        data-testid="fund-manual-calib-textarea"
                        aria-label={t('v1:overlapR4.manualCalibInput')}
                        rows={5}
                        value={calibText}
                        onChange={(e) => setCalibText(e.target.value)}
                        className="fv-input !h-auto w-full py-2 font-mono text-[11.5px]"
                      />
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {activeFund.isUserCalibrated ? (
                          <button
                            type="button"
                            data-testid="fund-manual-calib-reset-btn"
                            onClick={handleResetCalibration}
                            className="fv-btn !h-7 px-2.5 text-[11.5px]"
                          >
                            {t('v1:overlapR4.manualCalibReset')}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => setCalibModalOpen(false)}
                          className="fv-btn !h-7 px-2.5 text-[11.5px]"
                        >
                          {t('v1:overlapR4.manualCalibCancel')}
                        </button>
                        <button
                          type="button"
                          data-testid="fund-manual-calib-save-btn"
                          onClick={handleSaveCalibration}
                          className="fv-btn fv-btn-primary !h-7 px-3 text-[11.5px]"
                        >
                          {t('v1:overlapR4.manualCalibSave')}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[12.5px]">
                      <thead>
                        <tr
                          className="border-b text-left text-[11px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-muted)'
                          }}
                        >
                          <th className="py-1.5 pr-3 font-medium">
                            {t('v1:wavec.overlap.colHolding', { defaultValue: 'Constituent' })}
                          </th>
                          <th className="py-1.5 pr-3 font-medium">
                            {t('v1:wavec.overlap.colQoqTag', { defaultValue: 'QoQ Change' })}
                          </th>
                          <th className="py-1.5 pr-3 text-right font-medium">
                            {t('v1:wavec.overlap.colWeight', { defaultValue: 'Weight' })}
                          </th>
                          <th className="py-1.5 pr-3 text-right font-medium">
                            {t('v1:wavec.overlap.colDelta', { defaultValue: 'QoQ Delta' })}
                          </th>
                          <th className="py-1.5 text-right font-medium">
                            {t('v1:wavec.overlap.colLivePct', { defaultValue: 'Live Stock %' })}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {diffRows.map((row) => (
                          <tr
                            key={`${row.symbol}-${row.changeTag}`}
                            data-testid={`disclosure-row-${row.symbol}`}
                            className="fv-table-row"
                          >
                            <td className="py-2 pr-3">
                              <span
                                className="font-mono-num mr-1.5 font-semibold"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {row.symbol}
                              </span>
                              <span style={{ color: 'var(--ink-secondary)' }}>{row.name}</span>
                            </td>
                            <td className="py-2 pr-3">
                              <Badge tone={tagTone(row.changeTag)}>
                                {changeTagLabel(row.changeTag)}
                              </Badge>
                            </td>
                            <td
                              className="py-2 pr-3 text-right font-mono-num tabular-nums font-medium"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              <div className="inline-flex items-center justify-end gap-2">
                                <div
                                  className="hidden h-1.5 w-14 overflow-hidden rounded-full sm:block"
                                  style={{ backgroundColor: 'var(--border-hairline)' }}
                                >
                                  <div
                                    data-testid={`fund-weight-bar-${row.symbol}`}
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${Math.min(100, Math.max(4, Math.round((row.currentWeightBps / 2500) * 100)))}%`,
                                      backgroundColor: 'var(--accent)'
                                    }}
                                  />
                                </div>
                                <span>{formatBps(row.currentWeightBps)}</span>
                              </div>
                            </td>
                            <td
                              className="py-2 pr-3 text-right font-mono-num tabular-nums"
                              style={{
                                color:
                                  row.deltaWeightBps > 0
                                    ? 'var(--pnl-up)'
                                    : row.deltaWeightBps < 0
                                      ? 'var(--pnl-down)'
                                      : 'var(--ink-muted)'
                              }}
                            >
                              {formatBps(row.deltaWeightBps, true)}
                            </td>
                            <td
                              className="py-2 text-right font-mono-num tabular-nums"
                              style={{
                                color:
                                  row.liveChangeBps === null
                                    ? 'var(--ink-muted)'
                                    : row.liveChangeBps >= 0
                                      ? 'var(--pnl-up)'
                                      : 'var(--pnl-down)'
                              }}
                            >
                              {row.liveChangeBps === null
                                ? '--'
                                : formatBps(row.liveChangeBps, true)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'overlap' ? (
        <div data-testid="fund-overlap-matrix-view" className="flex flex-col gap-3">
          {/* G8 Custom Multi-Fund Overlap Selector (2-5 funds) */}
          <div
            data-testid="fund-custom-overlap-selector"
            className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:overlapR4.customCompareTitle')}
              </span>
              {overlapFundsTarget.length >= 2 ? (
                <Badge tone="accent">
                  {t('v1:overlapR4.customOverlapResult', {
                    count: String(overlapFundsTarget.length),
                    pct: formatBps(
                      multiFundIntersection.reduce((sum, s) => sum + s.minWeightBps, 0)
                    ),
                    shared: String(multiFundIntersection.length)
                  })}
                </Badge>
              ) : null}
            </div>
            <p className="m-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('v1:overlapR4.customCompareHint')}
            </p>
            <div className="flex flex-wrap gap-1.5" data-max-compare-funds={MAX_OVERLAP_COMPARE_FUNDS}>
              {allComparableFunds.slice(0, 16).map((f) => {
                const checked = customCompareCodes.includes(f.fundCode)
                return (
                  <button
                    key={`cmp-${f.fundCode}`}
                    type="button"
                    data-testid={`overlap-pick-${f.fundCode}`}
                    aria-pressed={checked}
                    onClick={() => toggleCustomCompareFund(f.fundCode)}
                    className={`fv-btn !h-6 !rounded-full px-2.5 text-[11px] ${
                      checked ? 'fv-btn-primary' : ''
                    }`}
                  >
                    <span className="font-mono-num">{f.fundCode}</span>
                    <span>{resolveFundName(f)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {overlapFundsTarget.length < 2 ? (
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('v1:wavec.overlap.needTwoFunds', {
                defaultValue:
                  'Hold or select at least 2 funds with Top-10 disclosures to inspect portfolio overlap.'
              })}
            </p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-left text-[11px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="py-1.5 pr-2 font-medium">
                        {t('v1:wavec.overlap.matrixCorner', { defaultValue: 'Fund \\ Fund' })}
                      </th>
                      {overlapFundsTarget.map((f) => (
                        <th
                          key={f.fundCode}
                          className="py-1.5 px-2 text-right font-mono-num font-medium"
                        >
                          {f.fundCode}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {overlapFundsTarget.map((rowFund) => (
                      <tr key={rowFund.fundCode} className="fv-table-row">
                        <td
                          className="py-2 pr-2 font-mono-num font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {rowFund.fundCode}
                        </td>
                        {overlapFundsTarget.map((colFund) => {
                          const val =
                            overlapData.matrix[rowFund.fundCode]?.[colFund.fundCode] ?? 0
                          const isDiag = rowFund.fundCode === colFund.fundCode
                          const isHigh = !isDiag && val >= 2500
                          return (
                            <td
                              key={`${rowFund.fundCode}-${colFund.fundCode}`}
                              data-testid={`overlap-cell-${rowFund.fundCode}-${colFund.fundCode}`}
                              className="py-2 px-2 text-right font-mono-num tabular-nums"
                              style={{
                                backgroundColor: isDiag
                                  ? 'var(--bg-subtle)'
                                  : isHigh
                                    ? 'var(--status-warn-soft)'
                                    : 'transparent',
                                color: isDiag
                                  ? 'var(--ink-muted)'
                                  : isHigh
                                    ? 'var(--status-warn)'
                                    : 'var(--ink-primary)',
                                fontWeight: isHigh ? 600 : 400
                              }}
                            >
                              {isDiag ? '100%' : formatBps(val)}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col gap-2">
                {overlapData.pairs.map((pair) => (
                  <div
                    key={`${pair.fundCodeA}-${pair.fundCodeB}`}
                    data-testid={`overlap-pair-${pair.fundCodeA}-${pair.fundCodeB}`}
                    className="rounded-[var(--radius-sm)] border p-3"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div
                        className="text-[12.5px] font-medium"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        <span className="font-mono-num">{pair.fundCodeA}</span>{' '}
                        {t(`v1:wavec.funds.${pair.fundCodeA}`, { defaultValue: pair.fundNameA })}{' '}
                        × <span className="font-mono-num">{pair.fundCodeB}</span>{' '}
                        {t(`v1:wavec.funds.${pair.fundCodeB}`, { defaultValue: pair.fundNameB })}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {pair.isFullIndexMatch ? (
                          <Badge tone="accent">
                            <span data-testid={`overlap-full-index-badge-${pair.fundCodeA}-${pair.fundCodeB}`}>
                              {t('v1:r6.overlap.sameIndexFullMatch', {
                                indexName: isEn
                                  ? (pair.matchedIndexNameEn ?? pair.matchedIndexKey ?? '')
                                  : (pair.matchedIndexNameZh ?? pair.matchedIndexKey ?? '')
                              })}
                            </span>
                          </Badge>
                        ) : null}
                        <Badge tone={pair.overlapBps >= 2500 ? 'warn' : 'accent'}>
                          {t('v1:wavec.overlap.pairOverlapBadge', {
                            defaultValue: 'Overlap {{pct}}',
                            pct: formatBps(pair.overlapBps)
                          })}
                        </Badge>
                      </div>
                    </div>
                    <div
                      className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {pair.sharedStocks.length === 0 ? (
                        <span>
                          {t('v1:wavec.overlap.noSharedStocks', {
                            defaultValue: 'No shared Top-10 holdings.'
                          })}
                        </span>
                      ) : (
                        pair.sharedStocks.slice(0, 6).map((st) => (
                          <Badge key={st.symbol} tone="neutral">
                            <span className="font-mono-num">{st.symbol}</span>
                            <span>{formatBps(st.minWeightBps)}</span>
                          </Badge>
                        ))
                      )}
                    </div>
                    <div
                      className="mt-1.5 text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {t('v1:wavec.overlap.coverageNotice', {
                        defaultValue:
                          'Computed across latest Top-10 disclosures (min coverage {{pct}}).',
                        pct: formatBps(pair.coverageNoticeBps)
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'discovery' ? (
        <div data-testid="fund-discovery-view" className="flex flex-col gap-3">
          {/* G8 4-in-1 Fund Discovery & Position Entry Guide Card */}
          <div
            data-testid="fund-discovery-guide-card"
            className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('v1:overlapR4.guideTitle')}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(
                [
                  {
                    id: 'search',
                    title: t('v1:overlapR4.guideStep3Title'),
                    desc: t('v1:overlapR4.guideStep3Desc')
                  },
                  {
                    id: 'ocr',
                    title: t('v1:overlapR4.guideStep4Title'),
                    desc: t('v1:overlapR4.guideStep4Desc')
                  }
                ] as const
              ).map((step) => (
                <button
                  key={step.id}
                  type="button"
                  data-testid={`fund-discovery-guide-btn-${step.id}`}
                  onClick={() => openModal('find_fund', { initialTab: step.id })}
                  className="rounded-[6px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div className="text-[11.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                    {step.title}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                    {step.desc}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {DISCOVERY_THEMES.map((theme) => {
                const active = selectedTheme === theme
                return (
                  <button
                    key={theme}
                    type="button"
                    data-testid={`discovery-theme-${theme}`}
                    aria-pressed={active}
                    onClick={() => setSelectedTheme(theme)}
                    className={`fv-btn !h-6 !rounded-full px-2.5 text-[11px] ${
                      active ? 'fv-btn-primary' : ''
                    }`}
                  >
                    {themeLabel(theme)}
                  </button>
                )
              })}
            </div>

            <div className="relative min-w-[210px]">
              <Search
                size={13}
                strokeWidth={1.85}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                style={{ color: 'var(--ink-muted)' }}
              />
              <input
                type="text"
                data-testid="discovery-company-search"
                value={companyQuery}
                onChange={(e) => setCompanyQuery(e.target.value)}
                placeholder={t('v1:wavec.overlap.searchPlaceholder', {
                  defaultValue: 'Find by company or ticker (e.g. NVDA, 00700)'
                })}
                className="fv-input w-full pl-8 text-[12px]"
              />
            </div>
          </div>

          {discoveryMatches.length === 0 ? (
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('v1:wavec.overlap.noDiscoveryMatches', {
                defaultValue: 'No curated funds match this theme or company filter.'
              })}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {discoveryMatches.map(({ fund, matchedHolding }) => (
                <button
                  key={fund.fundCode}
                  type="button"
                  data-testid={`discovery-fund-${fund.fundCode}`}
                  onClick={() => onSelectFund?.(fund.fundCode)}
                  className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border p-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span
                        className="font-mono-num mr-1.5 text-[12px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {fund.fundCode}
                      </span>
                      <span
                        className="text-[12.5px] font-medium"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {resolveFundName(fund)}
                      </span>
                    </div>
                    <span
                      className="shrink-0 font-mono-num tabular-nums text-[12px] font-semibold"
                      style={{
                        color:
                          fund.oneYearReturnBps >= 0
                            ? 'var(--pnl-up)'
                            : 'var(--pnl-down)'
                      }}
                    >
                      {formatBps(fund.oneYearReturnBps, true)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {matchedHolding ? (
                      <Badge tone="accent">
                        {t('v1:wavec.overlap.holdsCompanyBadge', {
                          defaultValue: 'Holds {{symbol}} {{pct}}',
                          symbol: matchedHolding.symbol,
                          pct: formatBps(matchedHolding.weightBps)
                        })}
                      </Badge>
                    ) : (
                      fund.holdings.slice(0, 3).map((h) => (
                        <Badge key={h.symbol} tone="neutral">
                          {h.symbol} {formatBps(h.weightBps)}
                        </Badge>
                      ))
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}
