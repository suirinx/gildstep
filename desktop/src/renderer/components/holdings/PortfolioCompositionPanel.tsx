import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { PieChart, Plus } from 'lucide-react'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import type { ComputedPosition, CurrencyCode, FundDisclosureRecord } from '@shared/types/domain'
import { formatMoney } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface DonutSliceItem {
  key: string
  label: string
  valueMinor: number
  weightPct: number
  color: string
}

const DONUT_PALETTE = [
  '#D6B872',
  '#75B89A',
  '#6E9BC4',
  '#B88DD9',
  '#D9866C',
  '#5FB5B8',
  '#A5A296'
] as const

export function buildValueWeightedSlices(
  entries: ReadonlyArray<{ key: string; label: string; valueMinor: number }>,
  otherLabel: string,
  maxSlices = 6
): DonutSliceItem[] {
  const positive = entries
    .filter((e) => Number.isFinite(e.valueMinor) && e.valueMinor > 0)
    .sort((a, b) => b.valueMinor - a.valueMinor)

  const total = positive.reduce((acc, e) => acc + e.valueMinor, 0)
  if (total <= 0) return []

  const top = positive.slice(0, maxSlices)
  const remainder = positive.slice(maxSlices).reduce((acc, e) => acc + e.valueMinor, 0)
  const merged =
    remainder > 0
      ? [...top, { key: '__other__', label: otherLabel, valueMinor: remainder }]
      : top

  return merged.map((item, idx) => ({
    key: item.key,
    label: item.label,
    valueMinor: item.valueMinor,
    weightPct: (item.valueMinor / total) * 100,
    color: DONUT_PALETTE[idx % DONUT_PALETTE.length]
  }))
}

function SvgDonutCard({
  testId,
  title,
  slices,
  currency,
  privacyBlur
}: {
  testId: string
  title: string
  slices: readonly DonutSliceItem[]
  currency: CurrencyCode
  privacyBlur: boolean
}) {
  const radius = 44
  const circumference = 2 * Math.PI * radius
  let cumulativeOffset = 0

  return (
    <section
      data-testid={testId}
      className="fv-panel flex flex-col gap-3 p-4"
    >
      <h3 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
        {title}
      </h3>

      {slices.length === 0 ? (
        <div className="py-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          --
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
          <svg
            width={116}
            height={116}
            viewBox="0 0 116 116"
            role="img"
            aria-label={title}
            className="shrink-0"
          >
            <circle
              cx={58}
              cy={58}
              r={radius}
              fill="none"
              stroke="var(--bg-subtle)"
              strokeWidth={16}
            />
            {slices.map((slice) => {
              const dashLen = (slice.weightPct / 100) * circumference
              const dashOffset = -cumulativeOffset
              cumulativeOffset += dashLen
              return (
                <circle
                  key={slice.key}
                  cx={58}
                  cy={58}
                  r={radius}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={16}
                  strokeDasharray={`${dashLen.toFixed(2)} ${(circumference - dashLen).toFixed(2)}`}
                  strokeDashoffset={dashOffset.toFixed(2)}
                  transform="rotate(-90 58 58)"
                />
              )
            })}
          </svg>

          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {slices.map((slice) => (
              <div
                key={slice.key}
                data-testid={`${testId}-slice-${slice.key}`}
                data-weight-pct={slice.weightPct.toFixed(1)}
                className="flex items-center justify-between gap-2 text-[12px] tabular-nums"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: slice.color }}
                  />
                  <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                    {slice.label}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono text-[11.5px]">
                  <span style={{ color: 'var(--ink-muted)' }}>
                    <MaskedValue
                      value={formatMoney(slice.valueMinor, currency)}
                      forceMask={privacyBlur}
                    />
                  </span>
                  <span className="min-w-[44px] text-right font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {slice.weightPct.toFixed(1)}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

export interface PortfolioCompositionPanelProps {
  positionsOverride?: readonly ComputedPosition[]
  fundDisclosuresOverride?: readonly FundDisclosureRecord[]
  baseCurrencyOverride?: CurrencyCode
  privacyBlurOverride?: boolean
}

export function PortfolioCompositionPanel({
  positionsOverride,
  fundDisclosuresOverride,
  baseCurrencyOverride,
  privacyBlurOverride
}: PortfolioCompositionPanelProps) {
  const { t } = useTranslation('v1')
  const storePositions = useAppStore((s) => s.positions)
  const storeDisclosures = useAppStore((s) => s.fundDisclosures)
  const settings = useAppStore((s) => s.settings)
  const storePrivacyBlur = useAppStore((s) => s.security.privacyBlur)
  const openModal = useAppStore((s) => s.openModal)

  const positions = positionsOverride ?? storePositions
  const fundDisclosures = fundDisclosuresOverride ?? storeDisclosures
  const baseCurrency = baseCurrencyOverride ?? settings?.baseCurrency ?? 'CNY'
  const privacyBlur = privacyBlurOverride ?? storePrivacyBlur

  const catalogByCode = useMemo(
    () => new Map(EXPANDED_QDII_FUND_CATALOG.map((c) => [c.fundCode.toUpperCase(), c])),
    []
  )

  const activePositions = useMemo(
    () => positions.filter((p) => p.quantityScaled > 0),
    [positions]
  )

  const pricedPositions = useMemo(
    () =>
      activePositions
        .filter((p) => p.marketValueBaseMinor !== null && p.marketValueBaseMinor > 0)
        .sort((a, b) => (b.marketValueBaseMinor ?? 0) - (a.marketValueBaseMinor ?? 0)),
    [activePositions]
  )

  const totalValueMinor = useMemo(
    () => pricedPositions.reduce((acc, p) => acc + (p.marketValueBaseMinor ?? 0), 0),
    [pricedPositions]
  )

  const kpis = useMemo(() => {
    const productCount = activePositions.length
    const pricedCount = pricedPositions.length
    const coveragePct = productCount > 0 ? (pricedCount / productCount) * 100 : 0
    const maxSinglePct =
      totalValueMinor > 0 && pricedPositions.length > 0
        ? ((pricedPositions[0].marketValueBaseMinor ?? 0) / totalValueMinor) * 100
        : 0
    const top3Minor = pricedPositions
      .slice(0, 3)
      .reduce((acc, p) => acc + (p.marketValueBaseMinor ?? 0), 0)
    const top5Minor = pricedPositions
      .slice(0, 5)
      .reduce((acc, p) => acc + (p.marketValueBaseMinor ?? 0), 0)
    const top3Pct = totalValueMinor > 0 ? (top3Minor / totalValueMinor) * 100 : 0
    const top5Pct = totalValueMinor > 0 ? (top5Minor / totalValueMinor) * 100 : 0

    return {
      productCount,
      pricedCount,
      coveragePct,
      maxSinglePct,
      top3Pct,
      top5Pct
    }
  }, [activePositions.length, pricedPositions, totalValueMinor])

  const otherLabel = t('r5b23.composition.otherBucket')

  // 1. Product Type Donut (strictly market-value weighted!)
  const productTypeSlices = useMemo(() => {
    const map = new Map<string, { label: string; valueMinor: number }>()
    for (const p of pricedPositions) {
      const val = p.marketValueBaseMinor ?? 0
      const code = p.asset.symbol.trim().toUpperCase()
      const isCatalogQdii = catalogByCode.has(code)
      let key = 'other'
      let label = t('r5b23.composition.typeOther')
      if (isCatalogQdii) {
        key = 'qdii'
        label = t('r5b23.composition.typeQdii')
      } else if (p.asset.market === 'CN_OTC_FUND') {
        key = 'cn_fund'
        label = t('r5b23.composition.typeCnFund')
      } else if (p.asset.market === 'US') {
        key = 'us_stock'
        label = t('r5b23.composition.typeUsStock')
      } else if (p.asset.market === 'CN_ETF') {
        key = 'cn_etf'
        label = t('r5b23.composition.typeCnEtf')
      } else if (p.asset.market === 'CN_A') {
        key = 'cn_stock'
        label = t('r5b23.composition.typeCnStock')
      } else if (p.asset.market === 'HK') {
        key = 'hk_stock'
        label = t('r5b23.composition.typeHkStock')
      }
      const prev = map.get(key)
      map.set(key, { label, valueMinor: (prev?.valueMinor ?? 0) + val })
    }
    return buildValueWeightedSlices(
      Array.from(map.entries()).map(([key, v]) => ({ key, ...v })),
      otherLabel
    )
  }, [catalogByCode, otherLabel, pricedPositions, t])

  // 2. Investment Direction Donut
  const directionSlices = useMemo(() => {
    const map = new Map<string, { label: string; valueMinor: number }>()
    for (const p of pricedPositions) {
      const val = p.marketValueBaseMinor ?? 0
      const code = p.asset.symbol.trim().toUpperCase()
      const cat = catalogByCode.get(code)
      let key = 'other'
      let label = t('r5b23.composition.dirOther')
      if (cat?.category === 'nasdaq100' || code === 'QQQ' || code === 'QQQM') {
        key = 'nasdaq100'
        label = t('r5b23.composition.dirNasdaq')
      } else if (cat?.category === 'sp500' || code === 'SPY' || code === 'VOO') {
        key = 'sp500'
        label = t('r5b23.composition.dirSp500')
      } else if (cat?.category === 'tech') {
        key = 'tech'
        label = t('r5b23.composition.dirGlobalTech')
      } else if (cat?.category === 'gold' || code === 'GLD' || code === '518880') {
        key = 'gold'
        label = t('r5b23.composition.dirGold')
      } else if (cat?.category === 'global') {
        key = 'global'
        label = t('r5b23.composition.dirGlobal')
      } else if (p.asset.market === 'CN_A' || p.asset.market === 'HK' || p.asset.market === 'CN_ETF') {
        key = 'china'
        label = t('r5b23.composition.dirChina')
      } else if (p.asset.market === 'US') {
        key = 'tech'
        label = t('r5b23.composition.dirGlobalTech')
      }
      const prev = map.get(key)
      map.set(key, { label, valueMinor: (prev?.valueMinor ?? 0) + val })
    }
    return buildValueWeightedSlices(
      Array.from(map.entries()).map(([key, v]) => ({ key, ...v })),
      otherLabel
    )
  }, [catalogByCode, otherLabel, pricedPositions, t])

  // 3. Individual Product Distribution Donut
  const holdingSlices = useMemo(() => {
    return buildValueWeightedSlices(
      pricedPositions.map((p) => ({
        key: p.asset.symbol,
        label: `${p.asset.symbol} · ${p.asset.name}`,
        valueMinor: p.marketValueBaseMinor ?? 0
      })),
      otherLabel
    )
  }, [otherLabel, pricedPositions])

  // 4. Region Allocation Donut
  const regionSlices = useMemo(() => {
    const map = new Map<string, { label: string; valueMinor: number }>()
    for (const p of pricedPositions) {
      const val = p.marketValueBaseMinor ?? 0
      const code = p.asset.symbol.trim().toUpperCase()
      const cat = catalogByCode.get(code)
      let key = 'other'
      let label = t('r5b23.fundDetail.regionNonEquity')
      if (p.asset.market === 'US' || cat?.category === 'nasdaq100' || cat?.category === 'sp500') {
        key = 'US'
        label = t('r5b23.fundDetail.regionUs')
      } else if (p.asset.market === 'HK') {
        key = 'HK'
        label = t('r5b23.fundDetail.regionHk')
      } else if (p.asset.market === 'JP') {
        key = 'JP'
        label = t('r5b23.fundDetail.regionJp')
      } else if (p.asset.market === 'CN_A' || p.asset.market === 'CN_ETF' || p.asset.market === 'CN_OTC_FUND') {
        key = 'CN'
        label = t('r5b23.fundDetail.regionCn')
      }
      const prev = map.get(key)
      map.set(key, { label, valueMinor: (prev?.valueMinor ?? 0) + val })
    }
    return buildValueWeightedSlices(
      Array.from(map.entries()).map(([key, v]) => ({ key, ...v })),
      otherLabel
    )
  }, [catalogByCode, otherLabel, pricedPositions, t])

  // 5. Currency Donut
  const currencySlices = useMemo(() => {
    const map = new Map<string, number>()
    for (const p of pricedPositions) {
      const ccy = p.asset.currency
      map.set(ccy, (map.get(ccy) ?? 0) + (p.marketValueBaseMinor ?? 0))
    }
    return buildValueWeightedSlices(
      Array.from(map.entries()).map(([key, valueMinor]) => ({ key, label: key, valueMinor })),
      otherLabel
    )
  }, [otherLabel, pricedPositions])

  // 6. Look-Through Underlying Exposure Donut
  const lookthroughSlices = useMemo(() => {
    const disclosureByCode = new Map<string, FundDisclosureRecord>()
    for (const fd of fundDisclosures) {
      disclosureByCode.set(fd.fundSymbol.trim().toUpperCase(), fd)
    }
    const exposureMap = new Map<string, { label: string; valueMinor: number }>()
    for (const p of pricedPositions) {
      const val = p.marketValueBaseMinor ?? 0
      const code = p.asset.symbol.trim().toUpperCase()
      const fd = disclosureByCode.get(code)
      const cat = catalogByCode.get(code)
      if (fd && fd.holdings.length > 0) {
        for (const h of fd.holdings) {
          const sym = h.underlyingSymbol.trim().toUpperCase()
          const contrib = Math.round((val * Math.max(0, h.weightBps)) / 10_000)
          if (contrib <= 0) continue
          const prev = exposureMap.get(sym)
          exposureMap.set(sym, {
            label: `${sym} · ${h.underlyingName}`,
            valueMinor: (prev?.valueMinor ?? 0) + contrib
          })
        }
      } else if (cat && cat.topHoldings.length > 0) {
        for (const h of cat.topHoldings) {
          const sym = h.symbol.trim().toUpperCase()
          const contrib = Math.round((val * Math.max(0, h.weightBps)) / 10_000)
          if (contrib <= 0) continue
          const prev = exposureMap.get(sym)
          exposureMap.set(sym, {
            label: `${sym} · ${h.name}`,
            valueMinor: (prev?.valueMinor ?? 0) + contrib
          })
        }
      } else {
        const prev = exposureMap.get(code)
        exposureMap.set(code, {
          label: `${code} · ${p.asset.name}`,
          valueMinor: (prev?.valueMinor ?? 0) + val
        })
      }
    }
    return buildValueWeightedSlices(
      Array.from(exposureMap.entries()).map(([key, v]) => ({ key, ...v })),
      otherLabel
    )
  }, [catalogByCode, fundDisclosures, otherLabel, pricedPositions])

  if (activePositions.length === 0) {
    return (
      <section
        data-testid="portfolio-composition-empty"
        className="fv-panel flex flex-col items-center justify-center gap-3 px-6 py-10 text-center"
      >
        <PieChart size={26} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
        <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          {t('r5b23.composition.emptyTitle')}
        </div>
        <p className="m-0 max-w-[420px] text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          {t('r5b23.composition.emptyDesc')}
        </p>
        <button
          type="button"
          onClick={() => openModal('find_fund', { initialTab: 'direction' })}
          className="fv-btn fv-btn-primary !h-8"
        >
          <Plus size={13.5} />
          <span>{t('r5b23.composition.findFundBtn')}</span>
        </button>
      </section>
    )
  }

  return (
    <div data-testid="portfolio-composition-panel" className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 text-[15px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.composition.title')}
          </h2>
          <p className="mt-0.5 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.composition.subtitle')}
          </p>
        </div>
        <Badge tone="neutral">
          {t('r5b23.composition.coverageNote', {
            pct: `${kpis.coveragePct.toFixed(0)}%`,
            priced: kpis.pricedCount,
            total: kpis.productCount
          })}
        </Badge>
      </div>

      {/* Top 4 KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div data-testid="composition-kpi-valuation" className="fv-panel p-3.5">
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.composition.kpiTotalVal')}
          </div>
          <div className="mt-1 font-mono text-[17px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            <MaskedValue
              value={formatMoney(totalValueMinor, baseCurrency)}
              forceMask={privacyBlur}
            />
          </div>
        </div>

        <div data-testid="composition-kpi-products" className="fv-panel p-3.5">
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.composition.kpiProducts')}
          </div>
          <div className="mt-1 font-mono text-[17px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            {kpis.productCount}
          </div>
        </div>

        <div data-testid="composition-kpi-max-single" className="fv-panel p-3.5">
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.composition.kpiMaxSingle')}
          </div>
          <div className="mt-1 font-mono text-[17px] font-semibold tabular-nums" style={{ color: 'var(--accent)' }}>
            {kpis.maxSinglePct.toFixed(1)}%
          </div>
        </div>

        <div data-testid="composition-kpi-top-concentration" className="fv-panel p-3.5">
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.composition.kpiTopConcentration')}
          </div>
          <div className="mt-1 font-mono text-[17px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            {kpis.top3Pct.toFixed(1)}% / {kpis.top5Pct.toFixed(1)}%
          </div>
        </div>
      </div>

      {/* 6 Value-Weighted SVG Donut Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SvgDonutCard
          testId="composition-donut-product-type"
          title={t('r5b23.composition.donutProductType')}
          slices={productTypeSlices}
          currency={baseCurrency}
          privacyBlur={privacyBlur}
        />
        <SvgDonutCard
          testId="composition-donut-direction"
          title={t('r5b23.composition.donutDirection')}
          slices={directionSlices}
          currency={baseCurrency}
          privacyBlur={privacyBlur}
        />
        <SvgDonutCard
          testId="composition-donut-fund-dist"
          title={t('r5b23.composition.donutFundDist')}
          slices={holdingSlices}
          currency={baseCurrency}
          privacyBlur={privacyBlur}
        />
        <SvgDonutCard
          testId="composition-donut-region"
          title={t('r5b23.composition.donutRegion')}
          slices={regionSlices}
          currency={baseCurrency}
          privacyBlur={privacyBlur}
        />
        <SvgDonutCard
          testId="composition-donut-currency"
          title={t('r5b23.composition.donutCurrency')}
          slices={currencySlices}
          currency={baseCurrency}
          privacyBlur={privacyBlur}
        />
        <SvgDonutCard
          testId="composition-donut-lookthrough"
          title={t('r5b23.composition.donutLookthrough')}
          slices={lookthroughSlices}
          currency={baseCurrency}
          privacyBlur={privacyBlur}
        />
      </div>
    </div>
  )
}
