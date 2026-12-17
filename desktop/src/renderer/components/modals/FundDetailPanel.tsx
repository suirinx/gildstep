import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowRight,
  Calendar,
  ChevronDown,
  ChevronUp,
  Layers,
  Plus,
  RefreshCw,
  Share2,
  Target,
  TrendingUp
} from 'lucide-react'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import type {
  FundHoldingsReportSnapshot,
  FundQuarterlyHistoryBundle
} from '@shared/schemas/round5PreloadTypes'
import type { IndependentQdiiQuotaRow } from '@shared/schemas/round5Contracts'
import {
  computeFundQuarterlyHoldingsEvolution,
  type FundQuarterlyDisclosureSnapshot
} from '@shared/engine/fundDiscoveryEngine'
import type {
  ComputedPosition,
  CurrencyCode,
  FundDisclosureRecord,
  Market
} from '@shared/types/domain'
import { PRICE_SCALE, QTY_SCALE } from '@shared/engine/money'
import { formatMoney } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface FundDetailTransactionItem {
  id: string
  occurredAt: string
  type: string
  totalAmountMinor: number
  currency: CurrencyCode
  note?: string | null
}

export interface FundDetailPanelProps {
  fundCode: string
  fundName?: string
  currency?: CurrencyCode
  position?: ComputedPosition | null
  disclosures?: readonly FundDisclosureRecord[]
  events?: readonly FundDetailTransactionItem[]
  estimatedChangePct?: number | null
  deviationSampleCount?: number
  privacyBlur?: boolean
  onCloseDrawer?: () => void
  onSelectPeerFund?: (target: {
    symbol: string
    name: string
    market: Market
    currency: CurrencyCode
  }) => void
}

function formatNav(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '--'
  return val.toFixed(4)
}

function formatSignedPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--'
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`
}

const REGION_COLORS: Record<string, string> = {
  'United States': '#D6B872',
  'Mainland China': '#75B89A',
  'Hong Kong': '#6E9BC4',
  Japan: '#B88DD9',
  Europe: '#D9866C',
  Global: '#A5A296'
}

export function FundDetailPanel({
  fundCode,
  fundName,
  currency,
  position: positionProp,
  disclosures: disclosuresProp,
  events: eventsProp,
  estimatedChangePct = null,
  deviationSampleCount = 0,
  privacyBlur: privacyBlurProp,
  onCloseDrawer,
  onSelectPeerFund
}: FundDetailPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')

  const storePositions = useAppStore((s) => s.positions)
  const storeDisclosures = useAppStore((s) => s.fundDisclosures)
  const storeSipPlans = useAppStore((s) => s.sipPlans)
  const storePrivacyBlur = useAppStore((s) => s.security.privacyBlur)
  const openModal = useAppStore((s) => s.openModal)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)

  const normCode = fundCode.trim().toUpperCase()
  const privacyBlur = privacyBlurProp ?? storePrivacyBlur

  const [holdingsTab, setHoldingsTab] = useState<'top10' | 'full'>('top10')
  const [showRegionHistory, setShowRegionHistory] = useState(false)
  const [fullHoldingsSnapshot, setFullHoldingsSnapshot] =
    useState<FundHoldingsReportSnapshot | null>(null)
  const [liveQuarterlyBundle, setLiveQuarterlyBundle] =
    useState<FundQuarterlyHistoryBundle | null>(null)
  const [loadingProHoldings, setLoadingProHoldings] = useState(false)
  const [singleFundQuota, setSingleFundQuota] = useState<IndependentQdiiQuotaRow | null>(null)
  const [loadingSingleQuota, setLoadingSingleQuota] = useState(false)

  const handleLoadSingleQuota = useCallback(async () => {
    const marketBridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (!marketBridge?.fetchQdiiQuotaBoard || !normCode) return
    setLoadingSingleQuota(true)
    try {
      const res = await marketBridge.fetchQdiiQuotaBoard({ fundCodes: [normCode] })
      if (res && res.ok && Array.isArray(res.data)) {
        const hit = (res.data as IndependentQdiiQuotaRow[]).find(
          (r) => r.fundCode?.toUpperCase() === normCode
        )
        if (hit) setSingleFundQuota(hit)
      }
    } catch {
      // Honest unverified state
    } finally {
      setLoadingSingleQuota(false)
    }
  }, [normCode])

  useEffect(() => {
    setSingleFundQuota(null)
    if (/^\d{6}$/.test(normCode)) {
      void handleLoadSingleQuota()
    }
  }, [handleLoadSingleQuota, normCode])

  const handleLoadFullHoldings = async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.fetchFundFullHoldings) return
    setLoadingProHoldings(true)
    try {
      const res = await r5.fetchFundFullHoldings({ fundCode: normCode })
      if (res && res.ok && res.data) {
        setFullHoldingsSnapshot(res.data)
      }
    } finally {
      setLoadingProHoldings(false)
    }
  }

  const handleLoadQuarterlyHistory = async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.fetchFundQuarterlyHistory) return
    setLoadingProHoldings(true)
    try {
      const res = await r5.fetchFundQuarterlyHistory({ fundCode: normCode })
      if (res && res.ok && res.data) {
        setLiveQuarterlyBundle(res.data)
      }
    } finally {
      setLoadingProHoldings(false)
    }
  }

  const catalogEntry = useMemo(
    () => EXPANDED_QDII_FUND_CATALOG.find((c) => c.fundCode.toUpperCase() === normCode) ?? null,
    [normCode]
  )

  const resolvedName =
    fundName?.trim() ||
    (catalogEntry ? (isZh ? catalogEntry.fundNameZh : catalogEntry.fundNameEn) : normCode)
  const resolvedCurrency: CurrencyCode = currency ?? catalogEntry?.currency ?? 'CNY'
  const resolvedCompany = catalogEntry
    ? isZh
      ? catalogEntry.fundCompanyZh
      : catalogEntry.fundCompanyEn
    : null

  const position = useMemo(() => {
    if (positionProp !== undefined) return positionProp
    return (
      storePositions.find(
        (p) => p.asset.symbol.trim().toUpperCase() === normCode && p.quantityScaled > 0
      ) ?? null
    )
  }, [normCode, positionProp, storePositions])

  const fundDisclosures = useMemo(() => {
    const src = disclosuresProp ?? storeDisclosures
    return src
      .filter((fd) => fd.fundSymbol.trim().toUpperCase() === normCode)
      .sort((a, b) => a.disclosedAt.localeCompare(b.disclosedAt))
  }, [disclosuresProp, normCode, storeDisclosures])

  const evolution = useMemo(() => {
    if (liveQuarterlyBundle?.evolution && liveQuarterlyBundle.evolution.quarterCount > 0) {
      return liveQuarterlyBundle.evolution
    }
    const snapshots: FundQuarterlyDisclosureSnapshot[] = fundDisclosures.map((fd) => ({
      fundCode: normCode,
      reportDate: fd.disclosedAt,
      quarterLabel: fd.disclosedAt.slice(0, 7),
      disclosureScope: fd.holdings.length > 15 ? 'full_portfolio' : 'top10',
      holdings: fd.holdings.map((h) => ({
        underlyingSymbol: h.underlyingSymbol,
        underlyingName: h.underlyingName,
        weightBps: h.weightBps
      }))
    }))
    if (snapshots.length === 0 && catalogEntry && catalogEntry.topHoldings.length > 0) {
      const baselineDate = '2026-09-30'
      snapshots.push({
        fundCode: normCode,
        reportDate: baselineDate,
        quarterLabel: baselineDate.slice(0, 7),
        disclosureScope: 'top10',
        holdings: catalogEntry.topHoldings.map((h) => ({
          underlyingSymbol: h.symbol,
          underlyingName: h.name,
          weightBps: h.weightBps,
          market: h.market
        }))
      })
    }
    return computeFundQuarterlyHoldingsEvolution(snapshots)
  }, [catalogEntry, fundDisclosures, normCode])

  const latestTransition =
    evolution.transitions.length > 0
      ? evolution.transitions[evolution.transitions.length - 1]
      : null

  const regionSegments = useMemo(() => {
    const latest =
      evolution.regionHistory.length > 0
        ? evolution.regionHistory[evolution.regionHistory.length - 1].weightsByRegionBps
        : {}
    const entries = Object.entries(latest).filter(([, w]) => w > 0)
    const totalBps = entries.reduce((acc, [, w]) => acc + w, 0)
    const rows = entries.map(([region, weightBps]) => ({
      region,
      weightBps,
      color: REGION_COLORS[region] ?? '#8E99A2'
    }))
    if (totalBps > 0 && totalBps < 10_000) {
      rows.push({
        region: 'Global',
        weightBps: 10_000 - totalBps,
        color: REGION_COLORS.Global
      })
    }
    return rows
  }, [evolution.regionHistory])

  const similarFunds = useMemo(() => {
    if (!catalogEntry) return EXPANDED_QDII_FUND_CATALOG.slice(0, 4)
    return EXPANDED_QDII_FUND_CATALOG.filter(
      (c) => c.category === catalogEntry.category && c.fundCode.toUpperCase() !== normCode
    ).slice(0, 4)
  }, [catalogEntry, normCode])

  const relatedEvents = useMemo(() => {
    const src = eventsProp ?? []
    return src.slice(0, 6)
  }, [eventsProp])

  const matchedSipPlans = useMemo(() => {
    return storeSipPlans.filter((sp) => {
      if (position && sp.assetId === position.assetId) return true
      return (
        sp.assetSymbol.trim().toUpperCase() === normCode ||
        sp.assetName.toUpperCase().includes(normCode)
      )
    })
  }, [normCode, position, storeSipPlans])

  const officialNav =
    fullHoldingsSnapshot?.officialNav ??
    (position?.marketPriceScaled && position.marketPriceScaled > 0
      ? position.marketPriceScaled / PRICE_SCALE
      : null)
  const previousOfficialNav = fullHoldingsSnapshot?.previousOfficialNav ?? null
  const avgCostNav =
    position?.avgCostUnitPriceScaled && position.avgCostUnitPriceScaled > 0
      ? position.avgCostUnitPriceScaled / PRICE_SCALE
      : null
  const estimatedNav =
    officialNav !== null && estimatedChangePct !== null
      ? officialNav * (1 + estimatedChangePct / 100)
      : null
  const shares = position ? position.quantityScaled / QTY_SCALE : 0

  const liveQuotaStatus = singleFundQuota?.statusField.value ?? 'unknown'
  const liveDailyLimitMinor = singleFundQuota?.dailyLimitMinorField.value ?? null

  const quotaStatusTone: BadgeTone =
    liveQuotaStatus === 'open_unlimited_verified'
      ? 'ok'
      : liveQuotaStatus === 'open_limit_unverified' || liveQuotaStatus === 'limited'
        ? 'warn'
        : liveQuotaStatus === 'suspended'
          ? 'danger'
          : 'neutral'

  const quotaStatusLabel = (): string => {
    if (liveQuotaStatus === 'open_unlimited_verified') return t('r6.quota.openUnlimitedVerified')
    if (liveQuotaStatus === 'open_limit_unverified') return t('r6.quota.openCapUnknown')
    if (liveQuotaStatus === 'limited') return t('r5b23.findFund.quotaLimited')
    if (liveQuotaStatus === 'suspended') return t('r5b23.findFund.quotaSuspended')
    return t('truthP0.quotaStatusUnknown')
  }

  const regionLabel = (region: string): string => {
    switch (region) {
      case 'United States':
        return t('r5b23.fundDetail.regionUs')
      case 'Mainland China':
        return t('r5b23.fundDetail.regionCn')
      case 'Hong Kong':
        return t('r5b23.fundDetail.regionHk')
      case 'Japan':
        return t('r5b23.fundDetail.regionJp')
      case 'Europe':
        return t('r5b23.fundDetail.regionEu')
      default:
        return t('r5b23.fundDetail.regionNonEquity')
    }
  }

  return (
    <div data-testid="fund-detail-panel" className="flex flex-col gap-3.5">
      {/* Section 1: Identity & Share Class */}
      <section data-testid="fund-detail-section-1" className="fv-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('r5b23.fundDetail.sectionIdentity')}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="font-mono text-[14px] font-semibold" style={{ color: 'var(--accent)' }}>
                {normCode}
              </span>
              <span className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {resolvedName}
              </span>
              {catalogEntry?.shareClass ? (
                <Badge tone="accent">{catalogEntry.shareClass}</Badge>
              ) : null}
              <Badge tone="neutral">{resolvedCurrency}</Badge>
            </div>
            {resolvedCompany ? (
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {resolvedCompany}
              </div>
            ) : null}
          </div>

          {/* Section 3 inline CTA: Official Returns Details > */}
          <button
            type="button"
            data-testid="fund-detail-section-3"
            onClick={() => {
              onCloseDrawer?.()
              navigateToViewTab('returns', 'calendar')
            }}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <TrendingUp size={12.5} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b23.fundDetail.officialReturnsBtn')}</span>
            <ArrowRight size={12} />
          </button>
        </div>
      </section>

      {/* Section 2: Intraday/Overnight Estimate vs Official NAV */}
      <section data-testid="fund-detail-section-2" className="fv-panel p-4">
        <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          {t('r5b23.fundDetail.sectionValuation')}
        </div>
        <div className="mt-2.5 grid grid-cols-3 gap-3 font-mono tabular-nums">
          <div className="rounded-[7px] border p-2.5" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="font-sans text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r5b23.fundDetail.estimatedNavLabel')}
            </div>
            <div className="mt-1 text-[14px] font-semibold" style={{ color: 'var(--accent)' }}>
              {formatNav(estimatedNav)}
            </div>
            <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {formatSignedPct(estimatedChangePct)}
            </div>
          </div>
          <div className="rounded-[7px] border p-2.5" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="font-sans text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r5b23.fundDetail.officialNavLabel')}
            </div>
            <div className="mt-1 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {formatNav(officialNav)}
            </div>
            <div className="font-sans text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('truthP0.qdiiQualityConfirmed')}
            </div>
          </div>
          <div className="rounded-[7px] border p-2.5" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="font-sans text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r5b23.fundDetail.prevNavLabel')}
            </div>
            <div className="mt-1 text-[14px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
              {formatNav(previousOfficialNav)}
            </div>
            <div className="font-sans text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              {fullHoldingsSnapshot?.reportPeriod
                ? `${fullHoldingsSnapshot.reportPeriod}${fullHoldingsSnapshot.disclosedAt ? ` · ${fullHoldingsSnapshot.disclosedAt.slice(0, 10)}` : ''}`
                : position?.navDate
                  ? position.navDate.slice(0, 10)
                  : position?.quoteAt
                    ? position.quoteAt.slice(0, 10)
                    : '—'}
            </div>
          </div>
        </div>
      </section>

      {/* Section 4: 2-Column My Position */}
      <section data-testid="fund-detail-section-4" className="fv-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.fundDetail.sectionMyHolding')}
          </div>
          <button
            type="button"
            data-testid="fund-detail-adjust-position-btn"
            onClick={() => {
              onCloseDrawer?.()
              openModal('quick_transaction', {
                eventType: 'BUY',
                symbol: normCode,
                name: resolvedName,
                market: 'CN_OTC_FUND',
                currency: resolvedCurrency,
                assetClass: 'mutual_fund'
              })
            }}
            className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
          >
            <Plus size={12} />
            <span>{t('r5b23.fundDetail.adjustPositionBtn')}</span>
          </button>
        </div>

        {position ? (
          <div className="mt-2.5 grid grid-cols-2 gap-3 text-[12px] tabular-nums">
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.fundDetail.avgCostNav')}
              </div>
              <div className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue value={formatNav(avgCostNav)} forceMask={privacyBlur} />
              </div>
            </div>
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.fundDetail.holdingShares')}
              </div>
              <div className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue value={shares.toFixed(2)} forceMask={privacyBlur} />
              </div>
            </div>
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.fundDetail.holdingMarketValue')}
              </div>
              <div className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue
                  value={
                    position.marketValueBaseMinor !== null
                      ? formatMoney(position.marketValueBaseMinor, resolvedCurrency)
                      : '--'
                  }
                  forceMask={privacyBlur}
                />
              </div>
            </div>
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.fundDetail.holdingUnrealizedPnl')}
              </div>
              <div
                className="font-mono font-semibold"
                style={{
                  color:
                    (position.unrealizedPnlBaseMinor ?? 0) > 0
                      ? 'var(--pnl-up)'
                      : (position.unrealizedPnlBaseMinor ?? 0) < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-primary)'
                }}
              >
                <MaskedValue
                  value={
                    position.unrealizedPnlBaseMinor !== null
                      ? formatMoney(position.unrealizedPnlBaseMinor, resolvedCurrency, {
                          showSign: true
                        })
                      : '--'
                  }
                  forceMask={privacyBlur}
                />
              </div>
            </div>
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.fundDetail.confidenceLabel')}
              </div>
              <div className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {latestTransition ? `${Math.min(100, Math.round(latestTransition.holdingsDiff.reduce((a, b) => a + (b.currentWeightBps ?? 0), 0) / 100))}%` : '--'}
              </div>
            </div>
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.fundDetail.strategyLabel')}
              </div>
              <div className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {catalogEntry?.category ?? 'QDII'}
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-2 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.fundDetail.notHeldNote')}
          </p>
        )}
      </section>

      {/* Section 5: NAV History & Single-Fund Deviation Review */}
      <section data-testid="fund-detail-section-5" className="fv-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.fundDetail.sectionDeviation')}
          </div>
          <Badge tone={deviationSampleCount >= 10 ? 'ok' : 'neutral'}>
            {t('r5b23.fundDetail.deviationSampleHint', { count: deviationSampleCount })}
          </Badge>
        </div>
      </section>

      {/* Section 6: Quarterly Top-10 & Full Portfolio Tab */}
      <section data-testid="fund-detail-section-6" className="fv-panel flex flex-col gap-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.fundDetail.sectionTop10')}
          </div>
          <div className="fv-segmented">
            <button
              type="button"
              data-testid="fund-detail-tab-top10"
              data-active={holdingsTab === 'top10' ? 'true' : 'false'}
              onClick={() => setHoldingsTab('top10')}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
            >
              {t('r5b23.fundDetail.tabTop10')}
            </button>
            <button
              type="button"
              data-testid="fund-detail-tab-full"
              data-active={holdingsTab === 'full' ? 'true' : 'false'}
              onClick={() => setHoldingsTab('full')}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
            >
              {t('r5b23.fundDetail.tabFullPortfolio')}
            </button>
          </div>
        </div>

        {holdingsTab === 'full' ? (
          <div data-testid="fund-detail-full-holdings-pane" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {fullHoldingsSnapshot
                  ? fullHoldingsSnapshot.isFullHoldings
                    ? t('r5b45.fundDetailPro.fullHoldingsLoaded', {
                        count: fullHoldingsSnapshot.holdings.length,
                        pct: `${(fullHoldingsSnapshot.totalDisclosedWeightBps / 100).toFixed(1)}%`
                      })
                    : t('r6.fundDetail.onlyTop10ReportAvailable', {
                        period: fullHoldingsSnapshot.reportPeriod
                      })
                  : t('r5b23.fundDetail.fullPortfolioUnavailable')}
              </span>
              <button
                type="button"
                data-testid="fund-detail-load-full-btn"
                disabled={loadingProHoldings}
                onClick={() => void handleLoadFullHoldings()}
                className="fv-btn !h-6 !px-2 !text-[11px]"
              >
                {t('r5b45.fundDetailPro.loadFullHoldingsBtn')}
              </button>
            </div>
            {fullHoldingsSnapshot &&
            fullHoldingsSnapshot.isFullHoldings &&
            fullHoldingsSnapshot.holdings.length > 0 ? (
              <div className="max-h-[260px] divide-y overflow-y-auto pr-1" style={{ borderColor: 'var(--border-hairline)' }}>
                {fullHoldingsSnapshot.holdings.map((h) => (
                  <div key={`${h.rank}-${h.underlyingSymbol}`} className="flex items-center justify-between gap-2 py-1 text-[11.5px] tabular-nums">
                    <span className="truncate">
                      <strong className="font-mono">{h.underlyingSymbol}</strong> · {h.underlyingName}
                    </span>
                    <span className="font-mono font-semibold">{(h.weightBps / 100).toFixed(2)}%</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : latestTransition ? (
          <div className="flex flex-col gap-2">
            {latestTransition.comparisonStatus === 'no_comparable_prior_report' ? (
              <div
                data-testid="fund-detail-no-prior-note"
                className="rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
              >
                {t('r5b23.fundDetail.noPriorReportNote')}
              </div>
            ) : null}
            <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {latestTransition.holdingsDiff.slice(0, 12).map((row) => (
                <div
                  key={row.underlyingKey}
                  data-testid={`fund-detail-holding-${row.symbol}`}
                  className="flex items-center justify-between gap-2 py-1.5 text-[12px] tabular-nums"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                      {row.symbol}
                    </span>
                    <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                      {row.name}
                    </span>
                    {row.changeStatus === 'entered_top10' || row.changeStatus === 'confirmed_new' ? (
                      <Badge tone="ok">{t('r5b23.fundDetail.statusNew')}</Badge>
                    ) : row.changeStatus === 'dropped_from_top10' || row.changeStatus === 'confirmed_exit' ? (
                      <Badge tone="warn">{t('r5b23.fundDetail.statusExitedTop10')}</Badge>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-[11.5px]">
                    <span style={{ color: 'var(--ink-primary)' }}>
                      {row.currentWeightBps !== null ? `${(row.currentWeightBps / 100).toFixed(2)}%` : '--'}
                    </span>
                    {row.weightDeltaBps !== null && row.changeStatus !== 'uncomparable_no_prior' ? (
                      <span
                        style={{
                          color:
                            row.weightDeltaBps > 0
                              ? 'var(--pnl-up)'
                              : row.weightDeltaBps < 0
                                ? 'var(--pnl-down)'
                                : 'var(--ink-muted)'
                        }}
                      >
                        {t('r5b23.fundDetail.statusDelta', {
                          delta: `${row.weightDeltaBps > 0 ? '+' : ''}${(row.weightDeltaBps / 100).toFixed(2)}%`
                        })}
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      {/* Section 7: Region Allocation Stacked Bar + Historical Quarters + Compare up to 10 Funds */}
      <section data-testid="fund-detail-section-7" className="fv-panel flex flex-col gap-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.fundDetail.sectionRegion')}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="fund-detail-refresh-quarters-btn"
              disabled={loadingProHoldings}
              onClick={() => void handleLoadQuarterlyHistory()}
              className="fv-btn !h-6 !px-2 !text-[11px]"
            >
              {t('r5b45.fundDetailPro.loadHistoryBtn')}
            </button>
            <button
              type="button"
              data-testid="fund-detail-region-history-toggle"
              onClick={() => setShowRegionHistory((v) => !v)}
              className="fv-btn !h-6 !px-2 !text-[11px]"
            >
              <span>
                {showRegionHistory
                  ? t('r5b23.fundDetail.hideHistoryQuarters')
                  : t('r5b23.fundDetail.viewHistoryQuarters')}
              </span>
              {showRegionHistory ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
            </button>
            <button
              type="button"
              data-testid="fund-detail-compare-10-btn"
              onClick={() => {
                onCloseDrawer?.()
                navigateToViewTab('holdings', 'lookthrough')
              }}
              className="fv-btn !h-6 !px-2 !text-[11px]"
            >
              <Layers size={11} />
              <span>{t('r5b23.fundDetail.compareUpTo10Btn')}</span>
            </button>
          </div>
        </div>

        <div className="flex h-2.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          {regionSegments.map((seg) => (
            <div
              key={seg.region}
              style={{
                width: `${(seg.weightBps / 100).toFixed(1)}%`,
                backgroundColor: seg.color
              }}
              title={`${regionLabel(seg.region)} ${(seg.weightBps / 100).toFixed(1)}%`}
            />
          ))}
        </div>

        <div className="flex flex-wrap gap-3 text-[11px] tabular-nums">
          {regionSegments.map((seg) => (
            <span key={seg.region} className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: seg.color }} />
              <span style={{ color: 'var(--ink-secondary)' }}>{regionLabel(seg.region)}</span>
              <span className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {(seg.weightBps / 100).toFixed(1)}%
              </span>
            </span>
          ))}
        </div>

        {showRegionHistory ? (
          <div data-testid="fund-detail-region-history" className="mt-1 flex flex-col gap-1 border-t pt-2 text-[11px]" style={{ borderColor: 'var(--border-hairline)' }}>
            {evolution.regionHistory.map((rh) => (
              <div key={rh.reportDate} className="flex items-center justify-between gap-2 font-mono">
                <span style={{ color: 'var(--ink-muted)' }}>{rh.quarterLabel}</span>
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {Object.entries(rh.weightsByRegionBps)
                    .map(([r, w]) => `${regionLabel(r)} ${(w / 100).toFixed(0)}%`)
                    .join(' · ')}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      {/* Section 8: Similar Funds Comparator */}
      <section data-testid="fund-detail-section-8" className="fv-panel flex flex-col gap-2 p-4">
        <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          {t('r5b23.fundDetail.sectionSimilar')}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {similarFunds.map((peer) => (
            <button
              key={peer.fundCode}
              type="button"
              onClick={() =>
                onSelectPeerFund?.({
                  symbol: peer.fundCode,
                  name: isZh ? peer.fundNameZh : peer.fundNameEn,
                  market: 'CN_OTC_FUND',
                  currency: peer.currency
                })
              }
              className="flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-2 text-left text-[11.5px] hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="min-w-0">
                <div className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                  {peer.fundCode}
                </div>
                <div className="truncate" style={{ color: 'var(--ink-primary)' }}>
                  {isZh ? peer.fundNameZh : peer.fundNameEn}
                </div>
              </div>
              <span className="shrink-0 font-mono font-semibold" style={{ color: 'var(--pnl-up)' }}>
                {peer.defaultOneYearReturnBps !== null
                  ? formatSignedPct(peer.defaultOneYearReturnBps / 100)
                  : '--'}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Section 9: On-Demand Single-Fund Subscription Quota Status (Honest, Zero Fake Unlimited) */}
      <section data-testid="fund-detail-section-9" className="fv-panel flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.fundDetail.sectionQuota')}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px]">
            <Badge tone={quotaStatusTone}>
              <span data-testid="fund-detail-quota-status-badge">{quotaStatusLabel()}</span>
            </Badge>
            <span className="font-mono tabular-nums" style={{ color: 'var(--ink-primary)' }}>
              {liveDailyLimitMinor !== null && liveDailyLimitMinor > 0
                ? formatMoney(liveDailyLimitMinor, resolvedCurrency)
                : liveQuotaStatus === 'open_unlimited_verified'
                  ? t('r6.quota.noCapVerified')
                  : t('truthP0.quotaLimitUnverified')}
            </span>
          </div>
          {singleFundQuota?.limitNoticeZh || singleFundQuota?.limitNoticeEn ? (
            <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {isZh ? singleFundQuota.limitNoticeZh : singleFundQuota.limitNoticeEn}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          data-testid="fund-detail-refresh-quota-btn"
          disabled={loadingSingleQuota}
          onClick={() => void handleLoadSingleQuota()}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <RefreshCw size={12.5} className={loadingSingleQuota ? 'animate-spin' : ''} />
          <span>{t('r6.quota.refreshSingleBtn')}</span>
        </button>
      </section>

      {/* Section 10: Top Holdings Upcoming Earnings */}
      <section data-testid="fund-detail-section-10" className="fv-panel flex items-center justify-between gap-2 p-4">
        <div>
          <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <Calendar size={13.5} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b23.fundDetail.sectionEarnings')}</span>
          </div>
          <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.fundDetail.noUpcomingEarnings')}
          </p>
        </div>
      </section>

      {/* Section 11: Single-Fund SIP Plan */}
      <section data-testid="fund-detail-section-11" className="fv-panel flex flex-wrap items-center justify-between gap-2 p-4">
        <div>
          <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <Target size={13.5} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b23.fundDetail.sectionSip')}</span>
          </div>
          <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {matchedSipPlans.length > 0
              ? matchedSipPlans.map((p) => `${p.assetSymbol} · ${p.assetName}`).join(' · ')
              : t('r5b23.fundDetail.noSipNote')}
          </p>
        </div>
        <button
          type="button"
          data-testid="fund-detail-create-sip-btn"
          onClick={() => {
            onCloseDrawer?.()
            if (typeof window !== 'undefined') {
              try {
                window.sessionStorage.setItem('gildstep.sipPrefillSymbol', normCode)
              } catch {
                // ignore
              }
            }
            navigateToViewTab('plan', 'auto_sip')
          }}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <span>{t('r5b23.fundDetail.createSipBtn')}</span>
        </button>
      </section>

      {/* Section 12: Transactions & Privacy-Safe Share Card */}
      <section data-testid="fund-detail-section-12" className="fv-panel flex flex-col gap-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.fundDetail.sectionTransactionsShare')}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="fund-detail-share-card-btn"
              onClick={() => {
                onCloseDrawer?.()
                openModal('share_card')
              }}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <Share2 size={12.5} />
              <span>{t('r5b23.fundDetail.shareCardBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="fund-detail-quick-buy-btn"
              onClick={() => {
                onCloseDrawer?.()
                openModal('quick_transaction', {
                  eventType: 'BUY',
                  symbol: normCode,
                  name: resolvedName,
                  market: 'CN_OTC_FUND',
                  currency: resolvedCurrency,
                  assetClass: 'mutual_fund'
                })
              }}
              className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
            >
              <Plus size={12} />
              <span>{t('r5b23.fundDetail.quickBuyBtn')}</span>
            </button>
          </div>
        </div>

        {relatedEvents.length === 0 ? (
          <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.fundDetail.noTransactionsNote')}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {relatedEvents.map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-2 py-1.5 text-[11.5px] tabular-nums">
                <span className="font-mono" style={{ color: 'var(--ink-muted)' }}>
                  {ev.occurredAt.slice(0, 10)} · {ev.type}
                </span>
                <span className="font-mono font-medium" style={{ color: 'var(--ink-primary)' }}>
                  <MaskedValue
                    value={formatMoney(ev.totalAmountMinor, ev.currency)}
                    forceMask={privacyBlur}
                  />
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
