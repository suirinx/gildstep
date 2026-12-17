import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Grid2x2, List, RefreshCw } from 'lucide-react'
import { computeGroupedSquarifiedTreemap } from '@shared/engine/squarifiedTreemap'
import { US_HEATMAP_CATALOG, EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import type {
  HeatmapAreaMode,
  HeatmapInstrumentEnrichment,
  HeatmapWithMarketCapResult
} from '@shared/schemas/round5PreloadTypes'
import type { ComputedPosition, CurrencyCode, FundDisclosureRecord, Market } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { formatMoney } from '../../i18n'

const HEATMAP_MODE_STORAGE_KEY = 'gildstep.heatmap.areaMode.v1'

function normalizeInitialHeatmapMode(
  raw: 'hot_us' | HeatmapAreaMode | undefined
): HeatmapAreaMode {
  if (raw === 'market_cap' || raw === 'my_holdings' || raw === 'change_abs') return raw
  if (raw === 'hot_us') return 'change_abs'
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(HEATMAP_MODE_STORAGE_KEY)
      if (saved === 'change_abs' || saved === 'market_cap' || saved === 'my_holdings') {
        return saved
      }
    } catch {
      // ignore storage errors
    }
  }
  return 'change_abs'
}

export interface SquarifiedHeatmapPanelProps {
  initialMode?: 'hot_us' | HeatmapAreaMode
  initialViewMode?: 'treemap' | 'list'
  initialData?: HeatmapWithMarketCapResult | null
  positionsOverride?: readonly ComputedPosition[]
  fundDisclosuresOverride?: readonly FundDisclosureRecord[]
  privacyBlurOverride?: boolean
  onSelectSymbol?: (target: {
    symbol: string
    name: string
    market: Market
    currency: CurrencyCode
  }) => void
}

function tileToneStyle(changeBps: number | null): { bg: string; fg: string; subFg: string } {
  if (changeBps === null || !Number.isFinite(changeBps)) {
    return {
      bg: 'var(--bg-subtle)',
      fg: 'var(--ink-primary)',
      subFg: 'var(--ink-secondary)'
    }
  }
  const mag = Math.abs(changeBps)
  const intensity = mag >= 300 ? 78 : mag >= 120 ? 66 : 54
  if (changeBps > 0) {
    return {
      bg: `color-mix(in srgb, var(--pnl-up) ${intensity}%, #101517)`,
      fg: '#F8FAFC',
      subFg: 'rgba(248, 250, 252, 0.88)'
    }
  }
  if (changeBps < 0) {
    return {
      bg: `color-mix(in srgb, var(--pnl-down) ${intensity}%, #101517)`,
      fg: '#F8FAFC',
      subFg: 'rgba(248, 250, 252, 0.88)'
    }
  }
  return {
    bg: 'var(--bg-surface)',
    fg: 'var(--ink-primary)',
    subFg: 'var(--ink-secondary)'
  }
}

function formatUsdCapCompact(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd) || usd <= 0) return '—'
  if (usd >= 1e12) return `$${(usd / 1e12).toFixed(2)}T`
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(1)}B`
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(0)}M`
  return `$${usd.toFixed(0)}`
}

function formatChangeCompact(changeBps: number | null, compact: boolean): string {
  if (changeBps === null || !Number.isFinite(changeBps)) return '—'
  const pct = changeBps / 100
  const decimals = compact ? 1 : 2
  return `${pct > 0 ? '+' : ''}${pct.toFixed(decimals)}%`
}

export function SquarifiedHeatmapPanel({
  initialMode,
  initialViewMode = 'treemap',
  initialData = null,
  positionsOverride,
  fundDisclosuresOverride,
  privacyBlurOverride,
  onSelectSymbol
}: SquarifiedHeatmapPanelProps) {
  const { t } = useTranslation('v1')
  const storePositions = useAppStore((s) => s.positions)
  const storeDisclosures = useAppStore((s) => s.fundDisclosures)
  const storePrivacyBlur = useAppStore((s) => s.security.privacyBlur)
  const settings = useAppStore((s) => s.settings)

  const positions = positionsOverride ?? storePositions
  const fundDisclosures = fundDisclosuresOverride ?? storeDisclosures
  const privacyBlur = privacyBlurOverride ?? storePrivacyBlur
  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  const [areaMode, setAreaMode] = useState<HeatmapAreaMode>(() =>
    normalizeInitialHeatmapMode(initialMode)
  )
  const mode: 'hot_us' | 'my_holdings' = areaMode === 'my_holdings' ? 'my_holdings' : 'hot_us'
  const [viewMode, setViewMode] = useState<'treemap' | 'list'>(initialViewMode)
  const [data, setData] = useState<HeatmapWithMarketCapResult | null>(initialData)
  const [loading, setLoading] = useState(false)

  const selectAreaMode = (next: HeatmapAreaMode) => {
    setAreaMode(next)
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(HEATMAP_MODE_STORAGE_KEY, next)
      } catch {
        // ignore storage errors
      }
    }
  }

  const holdingWeightsBySymbol = useMemo(() => {
    const map: Record<string, number> = {}
    for (const pos of positions) {
      if (pos.quantityScaled <= 0 || !pos.marketValueBaseMinor || pos.marketValueBaseMinor <= 0) {
        continue
      }
      const sym = pos.asset.symbol.trim().toUpperCase()
      map[sym] = (map[sym] ?? 0) + pos.marketValueBaseMinor
    }
    return map
  }, [positions])

  const loadHeatmap = useCallback(async (reqMode?: HeatmapAreaMode) => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge || typeof bridge.fetchHeatmapWithMarketCap !== 'function') return
    const targetMode = reqMode ?? areaMode
    setLoading(true)
    try {
      const res = await bridge.fetchHeatmapWithMarketCap({
        width: 920,
        height: 420,
        areaMode: targetMode,
        holdingWeightsBySymbol
      })
      if (res && res.ok && res.data) {
        setData(res.data)
      }
    } catch {
      // Honest degraded fallback handled below
    } finally {
      setLoading(false)
    }
  }, [areaMode, holdingWeightsBySymbol])

  useEffect(() => {
    if (!initialData) {
      void loadHeatmap(areaMode)
    }
  }, [areaMode, initialData, loadHeatmap])

  const hotItems: HeatmapInstrumentEnrichment[] = useMemo(() => {
    if (data?.items && data.items.length > 0) return data.items
    return US_HEATMAP_CATALOG.slice(0, 30).map((item) => ({
      symbol: item.symbol,
      name: item.name,
      groupId: item.category,
      groupLabel: item.category,
      instrumentKind: item.isEtf ? 'etf' : 'equity',
      marketCapUsd: null,
      etfAumUsd: null,
      aumAsOfDate: null,
      changeBps: null,
      price: null,
      quoteSource: 'unavailable',
      dataQuality: 'UNAVAILABLE'
    }))
  }, [data])

  const hotTreemap = useMemo(() => {
    if (data?.layout && data.areaMode === areaMode) return data.layout
    return computeGroupedSquarifiedTreemap<HeatmapInstrumentEnrichment>(
      hotItems.map((it) => ({
        id: it.symbol,
        label: it.name,
        groupId: it.groupId,
        groupLabel: it.groupLabel,
        weight:
          areaMode === 'change_abs'
            ? it.changeBps !== null
              ? Math.max(0.35, Math.abs(it.changeBps / 100))
              : null
            : it.marketCapUsd ?? it.etfAumUsd,
        changeBps: it.changeBps,
        meta: it
      })),
      { x: 0, y: 0, width: 920, height: 420 }
    )
  }, [areaMode, data, hotItems])

  const isEqualWeight =
    data?.isEqualWeightFallback === true ||
    hotTreemap.layoutMode === 'equal_weight_fallback' ||
    hotTreemap.usedFallbackWeights

  // Pro P10: My Holdings Heatmap (Direct US holdings + Look-Through from held QDII funds!)
  // NEVER substitutes cumulative `pos.returnRatio` for missing daily % change!
  const myHoldingsEntries = useMemo(() => {
    const catalogByCode = new Map(
      EXPANDED_QDII_FUND_CATALOG.map((c) => [c.fundCode.toUpperCase(), c])
    )
    const discByCode = new Map(
      fundDisclosures.map((fd) => [fd.fundSymbol.trim().toUpperCase(), fd])
    )
    const liveChangeBySym = new Map<string, number | null>()
    for (const it of data?.items ?? []) {
      liveChangeBySym.set(it.symbol.toUpperCase(), it.changeBps)
    }

    const agg = new Map<
      string,
      {
        symbol: string
        name: string
        valueBaseMinor: number
        sources: Set<string>
        isDirect: boolean
        changeBps: number | null
      }
    >()

    for (const pos of positions) {
      if (pos.quantityScaled <= 0 || !pos.marketValueBaseMinor || pos.marketValueBaseMinor <= 0) {
        continue
      }
      const sym = pos.asset.symbol.trim().toUpperCase()
      if (pos.asset.market === 'US') {
        const prev = agg.get(sym)
        if (prev) {
          prev.valueBaseMinor += pos.marketValueBaseMinor
          prev.isDirect = true
        } else {
          agg.set(sym, {
            symbol: sym,
            name: pos.asset.name,
            valueBaseMinor: pos.marketValueBaseMinor,
            sources: new Set(),
            isDirect: true,
            changeBps: liveChangeBySym.get(sym) ?? null
          })
        }
        continue
      }

      const fd = discByCode.get(sym)
      const cat = catalogByCode.get(sym)
      const holdings = fd
        ? fd.holdings.map((h) => ({
            symbol: h.underlyingSymbol.trim().toUpperCase(),
            name: h.underlyingName,
            weightBps: h.weightBps
          }))
        : cat
          ? cat.topHoldings.map((h) => ({
              symbol: h.symbol.trim().toUpperCase(),
              name: h.name,
              weightBps: h.weightBps
            }))
          : []

      for (const h of holdings) {
        const contrib = Math.round((pos.marketValueBaseMinor * Math.max(0, h.weightBps)) / 10_000)
        if (contrib <= 0) continue
        const prev = agg.get(h.symbol)
        if (prev) {
          prev.valueBaseMinor += contrib
          prev.sources.add(sym)
        } else {
          agg.set(h.symbol, {
            symbol: h.symbol,
            name: h.name,
            valueBaseMinor: contrib,
            sources: new Set([sym]),
            isDirect: false,
            changeBps: liveChangeBySym.get(h.symbol) ?? null
          })
        }
      }
    }

    return Array.from(agg.values()).sort((a, b) => b.valueBaseMinor - a.valueBaseMinor)
  }, [data?.items, fundDisclosures, positions])

  const myHoldingsTreemap = useMemo(() => {
    if (myHoldingsEntries.length === 0) return null
    const grpLabel = t('r5b45.heatmap.tabMyHoldings')
    return computeGroupedSquarifiedTreemap(
      myHoldingsEntries.slice(0, 24).map((e) => ({
        id: e.symbol,
        label: e.name,
        groupId: 'my_holdings',
        groupLabel: grpLabel,
        weight: e.valueBaseMinor,
        changeBps: e.changeBps,
        meta: e
      })),
      { x: 0, y: 0, width: 920, height: 380 }
    )
  }, [myHoldingsEntries, t])

  return (
    <section
      data-testid="squarified-heatmap-panel"
      data-mode={mode}
      data-view-mode={viewMode}
      className="fv-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Grid2x2 size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b45.heatmap.title')}
          </h2>
          {data ? (
            <Badge tone="neutral">
              {t('r6.heatmap.coverageCounts', {
                quoted: String(data.quotedCount),
                weighted: String(data.weightedCount)
              })}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="fv-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              data-testid="heatmap-mode-change_abs"
              data-active={areaMode === 'change_abs' ? 'true' : 'false'}
              aria-selected={areaMode === 'change_abs'}
              onClick={() => selectAreaMode('change_abs')}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11.5px]"
            >
              {t('r7.heatmap.modeChangeAbs')}
            </button>
            <button
              type="button"
              role="tab"
              data-testid="heatmap-mode-market_cap"
              data-active={areaMode === 'market_cap' ? 'true' : 'false'}
              aria-selected={areaMode === 'market_cap'}
              onClick={() => selectAreaMode('market_cap')}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11.5px]"
            >
              {t('r7.heatmap.modeMarketCap')}
            </button>
            <button
              type="button"
              role="tab"
              data-testid="heatmap-mode-my_holdings"
              data-active={areaMode === 'my_holdings' ? 'true' : 'false'}
              aria-selected={areaMode === 'my_holdings'}
              onClick={() => selectAreaMode('my_holdings')}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11.5px]"
            >
              {t('r7.heatmap.modeMyHoldings')}
            </button>
          </div>

          <div className="fv-segmented">
            <button
              type="button"
              data-testid="heatmap-view-treemap"
              data-active={viewMode === 'treemap' ? 'true' : 'false'}
              onClick={() => setViewMode('treemap')}
              className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
            >
              <Grid2x2 size={11.5} />
              <span>{t('r6.heatmap.viewTreemap')}</span>
            </button>
            <button
              type="button"
              data-testid="heatmap-view-list"
              data-active={viewMode === 'list' ? 'true' : 'false'}
              onClick={() => setViewMode('list')}
              className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
            >
              <List size={11.5} />
              <span>{t('r6.heatmap.viewList')}</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="heatmap-refresh-btn"
            disabled={loading}
            onClick={() => void loadHeatmap()}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw size={12.5} className={loading ? 'animate-spin' : ''} />
            <span>{t('r5b45.heatmap.refreshBtn')}</span>
          </button>
        </div>
      </div>

      {mode === 'hot_us' ? (
        <>
          {isEqualWeight ? (
            <div
              data-testid="heatmap-equal-weight-notice"
              className="rounded-[6px] border px-3 py-1.5 text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-muted)'
              }}
            >
              {t('r5b45.heatmap.equalWeightNotice')}
            </div>
          ) : null}

          {viewMode === 'list' ? (
            <div
              data-testid="heatmap-hot-us-list"
              className="overflow-x-auto rounded-[8px] border"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className="border-b text-left" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                    <th className="px-3 py-2 font-medium">{t('r6.heatmap.colSymbol')}</th>
                    <th className="px-3 py-2 font-medium">{t('r6.heatmap.colName')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('r6.heatmap.colPrice')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('r6.heatmap.colDailyChange')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('r6.heatmap.colCap')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {[...hotItems]
                    .sort((a, b) => (b.changeBps ?? -999_999) - (a.changeBps ?? -999_999))
                    .map((item) => (
                      <tr
                        key={item.symbol}
                        data-testid={`heatmap-list-row-${item.symbol}`}
                        onClick={() =>
                          onSelectSymbol?.({
                            symbol: item.symbol,
                            name: item.name,
                            market: 'US',
                            currency: 'USD'
                          })
                        }
                        className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <td className="px-3 py-2 font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                          {item.symbol}
                        </td>
                        <td className="px-3 py-2" style={{ color: 'var(--ink-primary)' }}>
                          {item.name}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                          {item.price !== null ? `$${item.price.toFixed(2)}` : '—'}
                        </td>
                        <td
                          className="px-3 py-2 text-right font-mono font-semibold tabular-nums"
                          style={{
                            color:
                              item.changeBps === null
                                ? 'var(--ink-muted)'
                                : item.changeBps > 0
                                  ? 'var(--pnl-up)'
                                  : item.changeBps < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-secondary)'
                          }}
                        >
                          {formatChangeCompact(item.changeBps, false)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          {formatUsdCapCompact(item.marketCapUsd ?? item.etfAumUsd)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div
              data-testid="heatmap-hot-us-canvas"
              data-weight-mode={hotTreemap.layoutMode}
              className="relative w-full overflow-hidden rounded-[8px] border"
              style={{
                height: '420px',
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              {hotTreemap.nodes.map((tile) => {
                const payload = tile.meta
                if (!payload) return null
                const tone = tileToneStyle(payload.changeBps)
                const leftPct = (tile.x / Math.max(1, hotTreemap.bounds.width)) * 100
                const topPct = (tile.y / Math.max(1, hotTreemap.bounds.height)) * 100
                const widthPct = (tile.width / Math.max(1, hotTreemap.bounds.width)) * 100
                const heightPct = (tile.height / Math.max(1, hotTreemap.bounds.height)) * 100
                const isCompact = widthPct < 12 || heightPct < 16
                const isLarge = widthPct >= 18 && heightPct >= 22
                const capText = formatUsdCapCompact(payload.marketCapUsd ?? payload.etfAumUsd)
                const chgText = formatChangeCompact(payload.changeBps, isCompact)

                return (
                  <button
                    key={tile.id}
                    type="button"
                    data-testid={`heatmap-tile-${payload.symbol}`}
                    onClick={() =>
                      onSelectSymbol?.({
                        symbol: payload.symbol,
                        name: payload.name,
                        market: 'US',
                        currency: 'USD'
                      })
                    }
                    title={`${payload.symbol} · ${payload.name} · ${formatChangeCompact(payload.changeBps, false)} · ${capText}`}
                    className="absolute flex flex-col items-start justify-between overflow-hidden border p-1.5 text-left transition-opacity hover:opacity-95"
                    style={{
                      left: `${leftPct.toFixed(3)}%`,
                      top: `${topPct.toFixed(3)}%`,
                      width: `${widthPct.toFixed(3)}%`,
                      height: `${heightPct.toFixed(3)}%`,
                      backgroundColor: tone.bg,
                      borderColor: 'var(--bg-canvas)'
                    }}
                  >
                    <div className="min-w-0 max-w-full">
                      <div
                        className="truncate font-mono font-bold leading-tight"
                        style={{
                          color: tone.fg,
                          fontSize: isLarge ? '13px' : isCompact ? '10.5px' : '11.5px'
                        }}
                      >
                        {payload.symbol}
                      </div>
                      {isLarge ? (
                        <div className="truncate text-[10px]" style={{ color: tone.subFg }}>
                          {payload.name}
                        </div>
                      ) : null}
                    </div>
                    <div
                      className="whitespace-nowrap font-mono font-semibold tabular-nums leading-tight"
                      style={{
                        color: tone.fg,
                        fontSize: isLarge ? '12.5px' : isCompact ? '10px' : '11px'
                      }}
                    >
                      {chgText}
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </>
      ) : myHoldingsEntries.length === 0 || !myHoldingsTreemap ? (
        <div
          data-testid="heatmap-my-holdings-empty"
          className="rounded-[8px] border border-dashed px-4 py-8 text-center text-[12px]"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
        >
          {t('r5b45.heatmap.myHoldingsEmpty')}
        </div>
      ) : viewMode === 'list' ? (
        <div
          data-testid="heatmap-my-holdings-list"
          className="overflow-x-auto rounded-[8px] border"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="border-b text-left" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                <th className="px-3 py-2 font-medium">{t('r6.heatmap.colSymbol')}</th>
                <th className="px-3 py-2 font-medium">{t('r6.heatmap.colSource')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('r6.heatmap.colDailyChange')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('r6.heatmap.colExposure')}</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {myHoldingsEntries.map((item) => (
                <tr key={item.symbol} data-testid={`heatmap-holding-row-${item.symbol}`}>
                  <td className="px-3 py-2 font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                    {item.symbol}
                  </td>
                  <td className="px-3 py-2 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    {item.isDirect
                      ? t('r5b45.heatmap.directHolding')
                      : t('r5b45.heatmap.lookthroughSource', {
                          source: Array.from(item.sources).join(', ')
                        })}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                    {formatChangeCompact(item.changeBps, false)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                    <MaskedValue value={formatMoney(item.valueBaseMinor, baseCurrency)} forceMask={privacyBlur} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div data-testid="heatmap-my-holdings-grid" className="flex flex-col gap-3">
          <div
            className="relative w-full overflow-hidden rounded-[8px] border"
            style={{
              height: '320px',
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            {myHoldingsTreemap.nodes.map((tile) => {
              const item = tile.meta
              if (!item) return null
              const tone = tileToneStyle(item.changeBps)
              const leftPct = (tile.x / Math.max(1, myHoldingsTreemap.bounds.width)) * 100
              const topPct = (tile.y / Math.max(1, myHoldingsTreemap.bounds.height)) * 100
              const widthPct = (tile.width / Math.max(1, myHoldingsTreemap.bounds.width)) * 100
              const heightPct = (tile.height / Math.max(1, myHoldingsTreemap.bounds.height)) * 100
              const isCompact = widthPct < 14 || heightPct < 18
              const sourceLabel = item.isDirect
                ? t('r5b45.heatmap.directHolding')
                : t('r5b45.heatmap.lookthroughSource', {
                    source: Array.from(item.sources).join(', ')
                  })

              return (
                <button
                  key={item.symbol}
                  type="button"
                  data-testid={`heatmap-holding-tile-${item.symbol}`}
                  onClick={() =>
                    onSelectSymbol?.({
                      symbol: item.symbol,
                      name: item.name,
                      market: 'US',
                      currency: 'USD'
                    })
                  }
                  className="absolute flex flex-col justify-between overflow-hidden border p-2 text-left"
                  style={{
                    left: `${leftPct.toFixed(3)}%`,
                    top: `${topPct.toFixed(3)}%`,
                    width: `${widthPct.toFixed(3)}%`,
                    height: `${heightPct.toFixed(3)}%`,
                    backgroundColor: tone.bg,
                    borderColor: 'var(--bg-canvas)'
                  }}
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11.5px] font-bold" style={{ color: tone.fg }}>
                      {item.symbol}
                    </div>
                    {!isCompact ? (
                      <div className="truncate text-[10px]" style={{ color: tone.subFg }}>
                        {sourceLabel}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex items-baseline justify-between gap-1 font-mono text-[10.5px] font-semibold tabular-nums" style={{ color: tone.fg }}>
                    <MaskedValue
                      value={formatMoney(item.valueBaseMinor, baseCurrency)}
                      forceMask={privacyBlur}
                    />
                    {item.changeBps !== null ? (
                      <span>{formatChangeCompact(item.changeBps, true)}</span>
                    ) : null}
                  </div>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {myHoldingsEntries.slice(0, 8).map((e) => (
              <Badge key={e.symbol} tone={e.isDirect ? 'accent' : 'neutral'}>
                {e.symbol} ·{' '}
                <MaskedValue value={formatMoney(e.valueBaseMinor, baseCurrency)} forceMask={privacyBlur} />
              </Badge>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
