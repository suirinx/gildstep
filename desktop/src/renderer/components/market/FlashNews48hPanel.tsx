import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Newspaper, RefreshCw, Sparkles } from 'lucide-react'
import type {
  AgentSummarizeFlashNews48hResult,
  MarketNewsflashItem
} from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

export type FlashNewsFilterTab = 'all' | 'related' | 'us' | 'cn_hk' | 'macro'

export interface FlashNews48hPanelProps {
  initialItems?: readonly MarketNewsflashItem[]
  compact?: boolean
}

function formatLocalMonthDayTime(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso.slice(0, 16).replace('T', ' ')
  const d = new Date(ms)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${min}`
}

async function openPublicLink(url: string): Promise<void> {
  if (!url || !/^https?:\/\//i.test(url)) return
  const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
  if (r5?.openPublicUrl) {
    await r5.openPublicUrl(url)
  }
}

export function FlashNews48hPanel({ initialItems, compact = false }: FlashNews48hPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const positions = useAppStore((s) => s.positions)
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)

  const [items, setItems] = useState<MarketNewsflashItem[]>(() =>
    initialItems ? [...initialItems] : []
  )
  const [loading, setLoading] = useState(false)
  const [filterTab, setFilterTab] = useState<FlashNewsFilterTab>('all')
  const [expandedOriginalIds, setExpandedOriginalIds] = useState<Record<string, boolean>>({})
  const [agentDigest, setAgentDigest] = useState<AgentSummarizeFlashNews48hResult | null>(null)
  const [summarizing, setSummarizing] = useState(false)

  const canUseAgentDigest = Boolean(
    agentFeatureConfig.enhancementsEnabled && agentFeatureConfig.toggles.newsDigestAndTranslate
  )

  const heldTokens = useMemo(() => {
    const tokens = new Set<string>()
    for (const p of positions) {
      if (p.quantityScaled <= 0) continue
      const sym = p.asset.symbol.trim().toUpperCase()
      if (sym.length >= 2) tokens.add(sym)
      const base = sym.split('.')[0]
      if (base.length >= 2) tokens.add(base)
    }
    return Array.from(tokens)
  }, [positions])

  const loadNews = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api?.getCrossAssetContext) return
    setLoading(true)
    try {
      const res = await api.getCrossAssetContext({
        includeNewsflash: true,
        newsflashScope: 'all',
        newsflashLimit: 80
      })
      if (res && res.ok && res.data && Array.isArray(res.data.marketNewsflash)) {
        const cutoff = Date.now() - 48 * 3_600_000
        const within48h = res.data.marketNewsflash.filter((item) => {
          const ts = Date.parse(item.publishedAt)
          return !Number.isFinite(ts) || ts >= cutoff
        })
        setItems(within48h)
      }
    } catch {
      // Keep honest empty/last state
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!initialItems) {
      void loadNews()
    }
  }, [initialItems, loadNews])

  const filteredItems = useMemo(() => {
    const cutoff = Date.now() - 48 * 3_600_000
    return items.filter((item) => {
      const ts = Date.parse(item.publishedAt)
      if (Number.isFinite(ts) && ts < cutoff) return false
      const hay = `${item.title} ${item.translatedTitle ?? ''} ${item.summary ?? ''}`.toUpperCase()
      if (filterTab === 'related') {
        if (heldTokens.length === 0) return false
        return heldTokens.some((tok) => hay.includes(tok))
      }
      if (filterTab === 'us') {
        return item.region === 'global' || item.source === 'yahoo_market_rss'
      }
      if (filterTab === 'cn_hk') {
        return item.region === 'cn'
      }
      if (filterTab === 'macro') {
        return (
          item.category === 'risk_notice' ||
          /fed|fomc|cpi|pce|gdp|payroll|rate|treasury|inflation|tariff|central bank|ecb|boj|pboc/i.test(
            hay
          )
        )
      }
      return true
    })
  }, [filterTab, heldTokens, items])

  const handleAgentDigest = async () => {
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api?.summarizeFlashNews48h || filteredItems.length === 0) return
    setSummarizing(true)
    try {
      const res = await api.summarizeFlashNews48h({
        items: filteredItems.slice(0, 30).map((it) => ({
          title: it.translatedTitle || it.title,
          summary: it.translatedSummary ?? it.summary ?? null,
          publishedAt: it.publishedAt,
          source: it.source
        })),
        focusTickers: heldTokens.slice(0, 10),
        locale: isZh ? 'zh-CN' : 'en'
      })
      if (res && res.ok && res.data) {
        setAgentDigest(res.data)
      }
    } catch {
      // ignore transient error
    } finally {
      setSummarizing(false)
    }
  }

  const displayItems = compact ? filteredItems.slice(0, 12) : filteredItems.slice(0, 50)

  return (
    <section
      data-testid="flash-news-48h-panel"
      className="fv-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Newspaper size={15.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r7.news.title48h')}
          </h2>
          <Badge tone="neutral">{t('r7.news.window48hBadge')}</Badge>
          {!canUseAgentDigest ? (
            <Badge tone="neutral">{t('r7.agentEnhancements.canEnhanceBadge')}</Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canUseAgentDigest ? (
            <button
              type="button"
              data-testid="news-agent-summarize-btn"
              disabled={summarizing || filteredItems.length === 0}
              onClick={() => void handleAgentDigest()}
              className="fv-btn !h-7 !px-2.5 !text-[11px]"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--accent)'
              }}
            >
              <Sparkles size={12} />
              <span>
                {summarizing ? t('r7.news.agentSummarizing') : t('r7.news.agentSummarizeBtn')}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="news-48h-refresh-btn"
            disabled={loading}
            onClick={() => void loadNews()}
            className="fv-icon-btn !h-7 !w-7"
            aria-label={t('r5b23.marketHome.refreshAll')}
          >
            <RefreshCw size={12.5} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 5 Filter Pills: All 48h | Related | US | CN/HK | Macro */}
      <div className="fv-segmented flex-wrap self-start" role="tablist">
        {(
          [
            { id: 'all', key: 'r7.news.tabAll48h' },
            { id: 'related', key: 'r7.news.tabRelated' },
            { id: 'us', key: 'r7.news.tabUs' },
            { id: 'cn_hk', key: 'r7.news.tabCnHk' },
            { id: 'macro', key: 'r7.news.tabMacro' }
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-testid={`news-48h-filter-${tab.id}`}
            aria-selected={filterTab === tab.id}
            data-active={filterTab === tab.id ? 'true' : undefined}
            onClick={() => setFilterTab(tab.id)}
            className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
          >
            {t(tab.key)}
          </button>
        ))}
      </div>

      {agentDigest ? (
        <div
          data-testid="news-agent-digest-card"
          className="flex flex-col gap-1.5 rounded-[8px] border p-3 text-[12px]"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--accent)' }}>
            <Sparkles size={13} />
            <span>{t('r7.news.agentSummaryTitle')}</span>
          </div>
          <p className="m-0 leading-relaxed">{isZh ? agentDigest.summaryZh : agentDigest.summaryEn}</p>
          {agentDigest.keyThemes.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span style={{ color: 'var(--ink-muted)' }}>{t('r7.news.agentKeyThemes')}:</span>
              {agentDigest.keyThemes.map((th) => (
                <Badge key={th} tone="neutral">{th}</Badge>
              ))}
            </div>
          ) : null}
          {agentDigest.impactedTickers.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
              <span className="font-sans" style={{ color: 'var(--ink-muted)' }}>
                {t('r7.news.agentImpactedTickers')}:
              </span>
              {agentDigest.impactedTickers.map((tk) => (
                <Badge key={tk} tone="accent">{tk}</Badge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {displayItems.length === 0 ? (
        <div
          data-testid="news-48h-empty"
          className="rounded-[8px] border border-dashed px-4 py-6 text-center text-[12px]"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
        >
          {t('r7.news.empty48h')}
        </div>
      ) : (
        <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
          {displayItems.map((item) => {
            const hasTranslated =
              Boolean(item.translatedTitle) && item.translatedTitle !== item.title
            const showOrig = Boolean(expandedOriginalIds[item.id])
            const displayTitle = hasTranslated && !showOrig ? item.translatedTitle! : item.title
            const displaySummary =
              hasTranslated && !showOrig
                ? item.translatedSummary ?? item.summary
                : item.originalSummary ?? item.summary
            return (
              <div
                key={item.id}
                data-testid={`news-48h-row-${item.id}`}
                className="flex flex-col gap-1 py-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-mono tabular-nums font-medium" style={{ color: 'var(--accent)' }}>
                      {formatLocalMonthDayTime(item.publishedAt)}
                    </span>
                    <Badge tone="neutral">{item.source}</Badge>
                    {item.translationStatus && item.translationStatus !== 'native' ? (
                      <Badge tone="accent">{item.translationStatus}</Badge>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    {hasTranslated ? (
                      <button
                        type="button"
                        data-testid={`news-toggle-orig-${item.id}`}
                        onClick={() =>
                          setExpandedOriginalIds((prev) => ({
                            ...prev,
                            [item.id]: !prev[item.id]
                          }))
                        }
                        className="text-[11px] font-medium"
                        style={{ color: 'var(--accent)' }}
                      >
                        {showOrig ? t('r7.news.showTranslated') : t('r7.news.showOriginal')}
                      </button>
                    ) : null}
                    {item.url ? (
                      <button
                        type="button"
                        onClick={() => void openPublicLink(item.url)}
                        className="inline-flex items-center gap-0.5 text-[11px]"
                        style={{ color: 'var(--ink-muted)' }}
                        aria-label={displayTitle}
                      >
                        <ExternalLink size={11.5} />
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="text-[12.5px] font-medium leading-snug" style={{ color: 'var(--ink-primary)' }}>
                  {displayTitle}
                </div>
                {displaySummary ? (
                  <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {displaySummary}
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
