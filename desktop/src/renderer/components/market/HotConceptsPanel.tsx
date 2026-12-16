import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Flame, Plus } from 'lucide-react'
import {
  EXPANDED_QDII_FUND_CATALOG,
  US_HOT_CONCEPT_THEMES,
  computeConceptThemePerformance
} from '@shared/engine/marketIntelligencePack'
import type { CurrencyCode, Market } from '@shared/types/domain'
import { Badge } from '../common/Badge'

export interface HotConceptsPanelProps {
  liveChangeBpsBySymbol?: Readonly<Record<string, number | null>>
  watchedSymbols?: readonly string[]
  onToggleWatchlist?: (symbol: string, displayName: string, market: Market, currency: CurrencyCode) => void
  onSelectSymbol?: (target: {
    symbol: string
    name: string
    market: Market
    currency: CurrencyCode
  }) => void
}

function fmtBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const pct = bps / 100
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

export function HotConceptsPanel({
  liveChangeBpsBySymbol = {},
  watchedSymbols = [],
  onToggleWatchlist,
  onSelectSymbol
}: HotConceptsPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const [selectedThemeId, setSelectedThemeId] = useState<string>(
    US_HOT_CONCEPT_THEMES[0]?.id ?? 'ai_compute'
  )

  const watchedSet = useMemo(
    () => new Set(watchedSymbols.map((s) => s.trim().toUpperCase())),
    [watchedSymbols]
  )

  const themePerf = useMemo(() => {
    const quotesRec: Record<string, { changeBps: number | null; price?: number | null }> = {}
    for (const [k, v] of Object.entries(liveChangeBpsBySymbol)) {
      quotesRec[k.toUpperCase()] = { changeBps: v }
    }
    return computeConceptThemePerformance(US_HOT_CONCEPT_THEMES, quotesRec)
  }, [liveChangeBpsBySymbol])

  const activeTheme = useMemo(
    () => US_HOT_CONCEPT_THEMES.find((th) => th.id === selectedThemeId) ?? US_HOT_CONCEPT_THEMES[0],
    [selectedThemeId]
  )

  const linkedFunds = useMemo(() => {
    if (!activeTheme) return []
    const syms = new Set(activeTheme.symbols.map((s) => s.toUpperCase()))
    return EXPANDED_QDII_FUND_CATALOG.filter((f) =>
      f.topHoldings.some((h) => syms.has(h.symbol.toUpperCase()))
    ).slice(0, 4)
  }, [activeTheme])

  return (
    <section data-testid="hot-concepts-panel" className="fv-panel flex flex-col gap-3.5 p-4">
      <div>
        <h2 className="m-0 flex items-center gap-2 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          <Flame size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <span>{t('r5b45.concepts.title')}</span>
        </h2>
        <p className="mt-0.5 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          {t('r5b45.concepts.subtitle')}
        </p>
      </div>

      {/* Theme Cards */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {themePerf.map((perf) => {
          const active = perf.id === activeTheme?.id
          return (
            <button
              key={perf.id}
              type="button"
              data-testid={`concept-theme-card-${perf.id}`}
              aria-pressed={active}
              onClick={() => setSelectedThemeId(perf.id)}
              className="flex flex-col items-start gap-1 rounded-[8px] border p-3 text-left transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)'
              }}
            >
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {isZh ? perf.nameZh : perf.nameEn}
              </span>
              <span
                className="font-mono text-[12px] font-semibold tabular-nums"
                style={{
                  color:
                    perf.avgChangeBps === null
                      ? 'var(--ink-muted)'
                      : perf.avgChangeBps > 0
                        ? 'var(--pnl-up)'
                        : perf.avgChangeBps < 0
                          ? 'var(--pnl-down)'
                          : 'var(--ink-secondary)'
                }}
              >
                {fmtBps(perf.avgChangeBps)}
              </span>
            </button>
          )
        })}
      </div>

      {activeTheme ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* Constituents */}
          <div className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r5b45.concepts.constituentsTitle')}
            </div>
            <div className="mt-2 divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {activeTheme.symbols.map((rawSym) => {
                const sym = rawSym.toUpperCase()
                const chg = liveChangeBpsBySymbol[sym] ?? null
                const watched = watchedSet.has(sym)
                return (
                  <div
                    key={sym}
                    data-testid={`concept-constituent-${sym}`}
                    className="flex items-center justify-between gap-2 py-2 text-[12px]"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onSelectSymbol?.({
                          symbol: sym,
                          name: sym,
                          market: 'US',
                          currency: 'USD'
                        })
                      }
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                        {sym}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                      <span
                        style={{
                          color:
                            chg === null
                              ? 'var(--ink-muted)'
                              : chg > 0
                                ? 'var(--pnl-up)'
                                : chg < 0
                                  ? 'var(--pnl-down)'
                                  : 'var(--ink-secondary)'
                        }}
                      >
                        {fmtBps(chg)}
                      </span>
                      <button
                        type="button"
                        data-testid={`concept-watch-${sym}`}
                        onClick={() => onToggleWatchlist?.(sym, sym, 'US', 'USD')}
                        className={`fv-btn !h-6 !px-2 !text-[10.5px] ${watched ? 'fv-btn-primary' : ''}`}
                      >
                        {watched ? <Check size={11} /> : <Plus size={11} />}
                        <span>
                          {watched
                            ? t('r5b45.concepts.inWatchlist')
                            : t('r5b45.concepts.addWatchlist')}
                        </span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Linked QDII / ETF Funds */}
          <div className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r5b45.concepts.linkedFundsTitle')}
            </div>
            <div className="mt-2 divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {linkedFunds.map((f) => {
                const watched = watchedSet.has(f.fundCode.toUpperCase())
                const fname = isZh ? f.fundNameZh : f.fundNameEn
                return (
                  <div key={f.fundCode} className="flex items-center justify-between gap-2 py-2 text-[12px]">
                    <button
                      type="button"
                      onClick={() =>
                        onSelectSymbol?.({
                          symbol: f.fundCode,
                          name: fname,
                          market: 'CN_OTC_FUND',
                          currency: f.currency
                        })
                      }
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                        {f.fundCode}
                      </span>
                      <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                        {fname}
                      </span>
                      <Badge tone="neutral">{f.currency}</Badge>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleWatchlist?.(f.fundCode, fname, 'CN_OTC_FUND', f.currency)}
                      className={`fv-btn !h-6 !px-2 !text-[10.5px] ${watched ? 'fv-btn-primary' : ''}`}
                    >
                      {watched ? <Check size={11} /> : <Plus size={11} />}
                      <span>
                        {watched
                          ? t('r5b45.concepts.inWatchlist')
                          : t('r5b45.concepts.addWatchlist')}
                      </span>
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
