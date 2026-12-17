import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bookmark, Loader2, Plus, ScanText, Search } from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import type { GildstepSymbolSearchItem } from '../../types/gildstepMarket'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'

export type FindFundWizardTab = 'search' | 'ocr'

export interface FindFundWizardModalProps {
  forceOpen?: boolean
  initialTab?: FindFundWizardTab | 'direction' | 'company'
  initialQuery?: string
  initialResults?: readonly GildstepSymbolSearchItem[]
  onCloseOverride?: () => void
  onLaunchOcr?: () => void
}

const CN_EXCHANGE_ETF_RE = /^(?:(?:51|56|58)\d{4}|159\d{3})$/
const CN_LOF_DUAL_RE = /^(?:16|50)\d{4}$/
const CN_6DIGIT_RE = /^(\d{6})(?:\.(?:SS|SZ|SH|BJ))?$/i

function normalizeSearchBaseCode(symbol: string): string {
  const clean = symbol.trim().toUpperCase()
  const cnMatch = CN_6DIGIT_RE.exec(clean)
  return cnMatch ? cnMatch[1] : clean
}

function candidateRank(item: GildstepSymbolSearchItem, preferEtf: boolean): number {
  let score = 0
  if (preferEtf && item.market === 'CN_ETF') score += 100
  if (item.isLocalHolding) score += 40
  if (!item.symbol.includes('.')) score += 10
  if (!item.isOnlineResult) score += 5
  return score
}

/**
 * Deduplicates symbol search rows for the Add Holding wizard:
 * - Pure CN exchange ETFs (`51xxxx`/`56xxxx`/`58xxxx`/`159xxx`) collapse into ONE `CN_ETF` row
 *   so duplicate `CN_A`/`CN_OTC_FUND`/`.SS` rows never clutter the list.
 * - Dual-traded CN LOFs (`16xxxx`/`50xxxx`) retain distinct `CN_ETF` + `CN_OTC_FUND` rows when both exist.
 * - All other symbols collapse identical `(baseCode, market)` duplicates cleanly.
 */
export function dedupeFindAssetResults(
  items: readonly GildstepSymbolSearchItem[]
): GildstepSymbolSearchItem[] {
  const byKey = new Map<string, GildstepSymbolSearchItem>()
  const order: string[] = []

  for (const item of items) {
    const baseCode = normalizeSearchBaseCode(item.symbol)
    const isPureEtf = CN_EXCHANGE_ETF_RE.test(baseCode)
    const isDualLof = CN_LOF_DUAL_RE.test(baseCode)

    // Collapse pure CN ETFs across markets into one canonical row; keep dual-traded LOF ETF vs OTC distinct
    const dedupeKey = isPureEtf
      ? `CN_PURE_ETF:${baseCode}`
      : isDualLof && (item.market === 'CN_ETF' || item.market === 'CN_OTC_FUND')
        ? `CN_LOF:${baseCode}:${item.market}`
        : `${baseCode}:${item.market}`

    const existing = byKey.get(dedupeKey)
    if (!existing) {
      byKey.set(dedupeKey, item)
      order.push(dedupeKey)
    } else if (candidateRank(item, isPureEtf) > candidateRank(existing, isPureEtf)) {
      byKey.set(dedupeKey, item)
    }
  }

  // If a dual-traded LOF already has CN_ETF or CN_OTC_FUND, drop any spurious CN_A row for the same code
  const lofHasRealMarket = new Set<string>()
  for (const key of order) {
    if (key.startsWith('CN_LOF:')) {
      lofHasRealMarket.add(key.split(':')[1])
    }
  }

  const out: GildstepSymbolSearchItem[] = []
  for (const key of order) {
    const item = byKey.get(key)
    if (!item) continue
    const baseCode = normalizeSearchBaseCode(item.symbol)
    if (CN_LOF_DUAL_RE.test(baseCode) && item.market === 'CN_A' && lofHasRealMarket.has(baseCode)) {
      continue
    }
    out.push(item)
  }
  return out
}

function normalizeWizardTab(raw: unknown): FindFundWizardTab {
  return raw === 'ocr' ? 'ocr' : 'search'
}

export function FindFundWizardModal({
  forceOpen = false,
  initialTab,
  initialQuery = '',
  initialResults,
  onCloseOverride,
  onLaunchOcr
}: FindFundWizardModalProps) {
  const { t, i18n } = useTranslation('v1')
  const activeLocale: 'zh-CN' | 'en' = i18n.language === 'en' ? 'en' : 'zh-CN'

  const activeModal = useAppStore((s) => s.activeModal)
  const modalPayload = useAppStore((s) => s.modalPayload)
  const closeModal = useAppStore((s) => s.closeModal)
  const openModal = useAppStore((s) => s.openModal)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const allowOnline = useAppStore((s) => s.uiPreferences.allowOnlineSymbolSearch)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = forceOpen || activeModal === 'find_fund'
  const [activeTab, setActiveTab] = useState<FindFundWizardTab>(() =>
    normalizeWizardTab(initialTab ?? modalPayload?.initialTab)
  )
  const [searchQuery, setSearchQuery] = useState(initialQuery)
  const [results, setResults] = useState<GildstepSymbolSearchItem[]>(() =>
    initialResults ? dedupeFindAssetResults(initialResults) : []
  )
  const [searching, setSearching] = useState(false)
  const [addedWatchSymbols, setAddedWatchSymbols] = useState<string[]>([])
  const seqRef = useRef(0)

  useEffect(() => {
    if (isOpen) {
      setActiveTab(normalizeWizardTab(initialTab ?? modalPayload?.initialTab))
    }
  }, [initialTab, isOpen, modalPayload?.initialTab])

  // Live full-market stock + ETF + fund search (ZERO pre-listed library items on empty input!)
  useEffect(() => {
    if (!isOpen || activeTab !== 'search') return
    const trimmed = searchQuery.trim()
    if (trimmed.length === 0) {
      setResults([])
      setSearching(false)
      return
    }
    const bridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (!bridge || typeof bridge.searchSymbols !== 'function') {
      setResults([])
      setSearching(false)
      return
    }
    const seq = ++seqRef.current
    setSearching(true)
    const timer = window.setTimeout(() => {
      void bridge
        .searchSymbols({
          query: trimmed,
          allowOnline,
          limit: 20,
          locale: activeLocale
        })
        .then((res) => {
          if (seq !== seqRef.current) return
          if (res && res.ok && res.data && Array.isArray(res.data.merged)) {
            setResults(dedupeFindAssetResults(res.data.merged))
          } else {
            setResults([])
          }
        })
        .catch(() => {
          if (seq === seqRef.current) setResults([])
        })
        .finally(() => {
          if (seq === seqRef.current) setSearching(false)
        })
    }, 160)

    return () => window.clearTimeout(timer)
  }, [activeLocale, activeTab, allowOnline, isOpen, searchQuery])

  if (!isOpen) return null

  const handleClose = () => {
    if (onCloseOverride) {
      onCloseOverride()
    } else {
      closeModal()
    }
  }

  const handleAddHolding = (item: GildstepSymbolSearchItem) => {
    handleClose()
    openModal('quick_transaction', {
      eventType: 'BUY',
      symbol: item.symbol,
      name: item.name,
      market: item.market,
      currency: item.currency,
      assetClass: item.assetClass
    })
  }

  const handleAddWatchlist = async (item: GildstepSymbolSearchItem) => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    const sym = item.symbol.trim().toUpperCase()
    try {
      if (r5?.listWatchlist && r5?.saveWatchlistOrder) {
        const cur = await r5.listWatchlist({ listKind: 'watchlist' })
        const existing = cur && cur.ok && Array.isArray(cur.data) ? cur.data : []
        if (!existing.some((e) => e.symbol.toUpperCase() === sym)) {
          await r5.saveWatchlistOrder({
            listKind: 'watchlist',
            items: [
              ...existing.map((e, i) => ({
                symbol: e.symbol,
                market: e.market,
                displayName: e.displayName,
                currency: e.currency,
                sortOrder: i
              })),
              {
                symbol: sym,
                market: item.market,
                displayName: item.name,
                currency: item.currency,
                sortOrder: existing.length
              }
            ]
          })
        }
      }
      setAddedWatchSymbols((prev) => (prev.includes(sym) ? prev : [...prev, sym]))
      pushToast({ tone: 'ok', title: t('r6.watchlist.addedToast', { symbol: sym }) })
    } catch {
      // ignore transient error
    }
  }

  const handleOpenDetail = (item: GildstepSymbolSearchItem) => {
    handleClose()
    openInstrumentDossier({
      assetId: item.localAssetId,
      symbol: item.symbol,
      market: item.market,
      currency: item.currency
    })
  }

  const handleLaunchOcr = () => {
    handleClose()
    if (onLaunchOcr) {
      onLaunchOcr()
    } else {
      navigateToViewTab('holdings', 'positions')
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('r6.findAsset.title')}
      description={t('r6.findAsset.subtitle')}
      widthClass="max-w-[700px]"
    >
      <div data-testid="find-fund-wizard-modal" className="flex flex-col gap-4">
        {/* Clean 2-Tab Bar: Search & Add | Screenshot OCR */}
        <div className="fv-segmented flex-wrap self-start">
          <button
            type="button"
            data-testid="find-fund-tab-search"
            data-active={activeTab === 'search' ? 'true' : 'false'}
            onClick={() => setActiveTab('search')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
          >
            <Search size={13} />
            <span>{t('r5b23.findFund.tabSearch')}</span>
          </button>
          <button
            type="button"
            data-testid="find-fund-tab-ocr"
            data-active={activeTab === 'ocr' ? 'true' : 'false'}
            onClick={() => setActiveTab('ocr')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
          >
            <ScanText size={13} />
            <span>{t('r5b23.findFund.tabOcr')}</span>
          </button>
        </div>

        {activeTab === 'search' ? (
          <div data-testid="find-fund-search-pane" className="flex flex-col gap-3">
            <div className="relative flex items-center">
              <Search
                size={14}
                className="pointer-events-none absolute left-3"
                style={{ color: 'var(--ink-muted)' }}
              />
              <input
                type="text"
                data-testid="find-fund-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('r6.findAsset.searchPlaceholder')}
                className="fv-input w-full !pr-9 !pl-9"
                autoComplete="off"
              />
              {searching ? (
                <Loader2
                  size={14}
                  className="fv-spin absolute right-3"
                  style={{ color: 'var(--accent)' }}
                />
              ) : null}
            </div>

            {searchQuery.trim().length === 0 ? (
              <div
                data-testid="find-fund-empty-prompt"
                className="rounded-[10px] border border-dashed px-4 py-8 text-center text-[12.5px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
              >
                {t('r6.findAsset.emptyPrompt')}
              </div>
            ) : searching && results.length === 0 ? (
              <div className="py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r6.search.searching')}
              </div>
            ) : results.length === 0 ? (
              <div
                data-testid="find-fund-no-matches"
                className="rounded-[10px] border border-dashed px-4 py-6 text-center text-[12px]"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
              >
                {t('r6.search.noMatches')}
              </div>
            ) : (
              <div className="flex max-h-[360px] flex-col gap-2 overflow-y-auto pr-1">
                {results.map((item) => {
                  const sym = item.symbol.toUpperCase()
                  const watched = addedWatchSymbols.includes(sym)
                  return (
                    <div
                      key={`${item.market}:${sym}`}
                      data-testid={`find-fund-result-${sym}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2.5"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => handleOpenDetail(item)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[12.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                            {sym}
                          </span>
                          <span className="truncate text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {item.name}
                          </span>
                          <Badge tone="neutral">
                            {t(`r6.marketLabels.${item.market}`, { defaultValue: item.market })}
                          </Badge>
                          <Badge tone="neutral">{item.currency}</Badge>
                          {item.isLocalHolding ? (
                            <Badge tone="accent">{t('r5b23.marketHome.watchlistHeldBadge')}</Badge>
                          ) : null}
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`find-fund-watch-${sym}`}
                          disabled={watched}
                          onClick={() => void handleAddWatchlist(item)}
                          className="fv-btn !h-7 !px-2 !text-[11px]"
                        >
                          <Bookmark size={11.5} />
                          <span>
                            {watched
                              ? t('r6.watchlist.addedShort')
                              : t('r6.watchlist.addAction')}
                          </span>
                        </button>
                        <button
                          type="button"
                          data-testid={`find-fund-add-${sym}`}
                          onClick={() => handleAddHolding(item)}
                          className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11px]"
                        >
                          <Plus size={12} />
                          <span>{t('r5b23.findFund.actionAddHolding')}</span>
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
          <div
            data-testid="find-fund-ocr-pane"
            className="flex flex-col items-center gap-3 rounded-[10px] border border-dashed px-6 py-8 text-center"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <ScanText size={26} style={{ color: 'var(--accent)' }} />
            <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r5b23.findFund.ocrTitle')}
            </div>
            <p className="m-0 max-w-[440px] text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r5b23.findFund.ocrDesc')}
            </p>
            <button
              type="button"
              data-testid="find-fund-launch-ocr-btn"
              onClick={handleLaunchOcr}
              className="fv-btn fv-btn-primary !h-8"
            >
              <ScanText size={13.5} />
              <span>{t('r5b23.findFund.ocrLaunchBtn')}</span>
            </button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
