import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText, useSystemText } from '@renderer/i18n'
import { formatPercent, normalizeLocale, tShared } from '@shared/i18n/core'
import {
  AlertTriangle,
  BarChart3,
  Bot,
  Building2,
  Compass,
  Cpu,
  ExternalLink,
  FlaskConical,
  Globe,
  ImageDown,
  Newspaper,
  Play,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Trash2,
  TrendingUp,
  Upload
} from 'lucide-react'
import type {
  IntelFeedSourceRecord,
  IntelRegion,
  KolHoldingChangeKind,
  KolPortfolioRecord
} from '@shared/types/domain'
import { toMinorUnits } from '@shared/engine/money'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { Dialog } from '../components/common/Dialog'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedNumberInput } from '../components/common/MaskedNumberInput'
import { MaskedValue } from '../components/common/MaskedValue'
import { AgentDecisionWorkbench } from '../components/v7/AgentDecisionWorkbench'
import { QuantLabPanel } from '../components/quant/QuantLabPanel'
import { MarketBreadthPanel } from '../components/v13/MarketBreadthPanel'
import {
  PublicQuoteAndKlineWorkbench,
  type PublicKlineTarget
} from '../components/wavec/PublicQuoteAndKlineWorkbench'
import { MarketRadarPanel } from '../components/wavec/MarketRadarPanel'
import { FlashNews48hPanel } from '../components/market/FlashNews48hPanel'
import { useAppStore } from '../stores/useAppStore'

export type IntelTab = 'decision' | 'kline' | 'radar' | 'breadth' | 'news' | 'quant' | 'kol'
type RegionFilter = 'all' | IntelRegion

type AdvancedModulesLike = {
  quantLab?: boolean
  shortTerm?: boolean
  kol13f?: boolean
  alertsJournalNav?: boolean
}

function resolveIntelTab(tab: string | null | undefined): IntelTab {
  if (
    tab === 'decision' ||
    tab === 'kline' ||
    tab === 'radar' ||
    tab === 'breadth' ||
    tab === 'news' ||
    tab === 'quant' ||
    tab === 'kol'
  ) {
    return tab
  }
  return 'decision'
}

export interface MarketIntelViewProps extends ViewSlotProps {
  initialTab?: IntelTab
}

function isSafeExternalUrl(url: string | null | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '--'
  return iso.replace('T', ' ').slice(0, 16)
}

export function MarketIntelView({ initialTab }: MarketIntelViewProps) {
  const { t, i18n } = useTranslation('intel')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()

  const changeKindMeta: Record<
    KolHoldingChangeKind,
    { label: string; tone: 'ok' | 'accent' | 'warn' | 'danger' | 'neutral' }
  > = {
    new: { label: t('newPosition'), tone: 'accent' },
    increased: { label: t('increased'), tone: 'ok' },
    decreased: { label: t('decreased'), tone: 'warn' },
    unchanged: { label: t('unchanged'), tone: 'neutral' },
    sold_out: { label: t('soldOut'), tone: 'danger' }
  }

  const formatBpsPct = (bps: number, showSign = false) =>
    (showSign && bps > 0 ? '+' : '') + formatPercent(locale, bps / 10_000)

  const settings = useAppStore((s) => s.settings)
  const activeProfile = useAppStore((s) => s.activeProfile)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const advancedModules = useAppStore(
    (s) => (s as typeof s & { advancedModules?: AdvancedModulesLike }).advancedModules
  )
  const intelFeeds = useAppStore((s) => s.intelFeeds)
  const intelItems = useAppStore((s) => s.intelItems)
  const kolPortfolios = useAppStore((s) => s.kolPortfolios)
  const kolSimulation = useAppStore((s) => s.kolSimulation)
  const researchReports = useAppStore((s) => s.researchReports)
  const marketIntelInitialTab = useAppStore((s) => s.marketIntelInitialTab)
  const consumeMarketIntelInitialTab = useAppStore((s) => s.consumeMarketIntelInitialTab)
  const loadingIntel = useAppStore((s) => s.loadingIntel)
  const refreshingIntel = useAppStore((s) => s.refreshingIntel)
  const refreshing13f = useAppStore((s) => s.refreshing13f)
  const simulatingKol = useAppStore((s) => s.simulatingKol)

  const loadIntelFeeds = useAppStore((s) => s.loadIntelFeeds)
  const addCustomIntelFeed = useAppStore((s) => s.addCustomIntelFeed)
  const toggleIntelFeed = useAppStore((s) => s.toggleIntelFeed)
  const deleteIntelFeed = useAppStore((s) => s.deleteIntelFeed)
  const refreshIntelFeeds = useAppStore((s) => s.refreshIntelFeeds)
  const loadIntelItems = useAppStore((s) => s.loadIntelItems)
  const loadKolPortfolios = useAppStore((s) => s.loadKolPortfolios)
  const importCustomKol = useAppStore((s) => s.importCustomKol)
  const deleteKolPortfolio = useAppStore((s) => s.deleteKolPortfolio)
  const refreshSec13f = useAppStore((s) => s.refreshSec13f)
  const simulateKolPortfolio = useAppStore((s) => s.simulateKolPortfolio)
  const openModal = useAppStore((s) => s.openModal)
  const pushToast = useAppStore((s) => s.pushToast)

  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  const [activeTab, setActiveTab] = useState<IntelTab>(() =>
    resolveIntelTab(initialTab ?? marketIntelInitialTab)
  )
  const [radarSelectedKlineTarget, setRadarSelectedKlineTarget] =
    useState<PublicKlineTarget | null>(null)

  useEffect(() => {
    if (!marketIntelInitialTab) return
    if (marketIntelInitialTab === 'share') {
      openModal('share_card')
    } else {
      setActiveTab(resolveIntelTab(marketIntelInitialTab))
    }
    consumeMarketIntelInitialTab()
  }, [consumeMarketIntelInitialTab, marketIntelInitialTab, openModal])

  const showQuantTab = Boolean(advancedModules?.quantLab) || activeTab === 'quant'
  const showKolTab = Boolean(advancedModules?.kol13f) || activeTab === 'kol'

  // Tab 1: News filters & RSS manager dialog
  const [regionFilter, setRegionFilter] = useState<RegionFilter>('all')
  const [matchedOnly, setMatchedOnly] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [expandedOriginalIds, setExpandedOriginalIds] = useState<Record<string, boolean>>({})
  const [liveTranslations, setLiveTranslations] = useState<
    Record<
      string,
      {
        translatedTitle: string
        translatedSummary: string | null
        originalTitle: string
        originalSummary: string | null
      }
    >
  >({})
  const [rssDialogOpen, setRssDialogOpen] = useState(false)
  const [newFeedName, setNewFeedName] = useState('')
  const [newFeedUrl, setNewFeedUrl] = useState('')
  const [newFeedRegion, setNewFeedRegion] = useState<IntelRegion>('cn')
  const [addingFeed, setAddingFeed] = useState(false)
  const [seedingPresets, setSeedingPresets] = useState(false)
  const [rssError, setRssError] = useState<string | null>(null)

  // Tab 2: KOL / 13F state
  const [selectedKolId, setSelectedKolId] = useState<string | null>(null)
  const [budgetDraft, setBudgetDraft] = useState('100000')
  const [feeBpsDraft, setFeeBpsDraft] = useState('5')
  const [simError, setSimError] = useState<string | null>(null)

  // Import custom KOL dialog
  const [kolDialogOpen, setKolDialogOpen] = useState(false)
  const [kolName, setKolName] = useState('')
  const [kolDisclosedAt, setKolDisclosedAt] = useState(() => new Date().toISOString().slice(0, 10))
  const [weightNoteDraft, setKolWeightNote] = useState<string | null>(null)
  const kolWeightNote = weightNoteDraft ?? t('defaultScope')
  const [kolRawText, setKolRawText] = useState('')
  const [kolImportError, setKolImportError] = useState<string | null>(null)
  const [importingKol, setImportingKol] = useState(false)

  const loadedNewsScopeRef = useRef<string | null>(null)
  const loadedKolScopeRef = useRef<string | null>(null)
  const intelFetchScopeKey = `${locale}:${activeProfile}:${ledgerGeneration}`

  useEffect(() => {
    setSimError(null)
    setRssError(null)
    setKolImportError(null)
    setExpandedOriginalIds({})
  }, [locale])

  // Instant re-translation when locale toggles on already-loaded intel news items
  useEffect(() => {
    const bridge = window.gildstepMarket
    if (!bridge || typeof bridge.translateIntelItems !== 'function' || intelItems.length === 0) {
      return
    }
    const needRetranslate = intelItems.some((item) => item.translationLocale !== locale)
    if (!needRetranslate) return
    let cancelled = false
    void bridge
      .translateIntelItems({
        targetLocale: locale,
        items: intelItems.slice(0, 60).map((item) => ({
          id: item.id,
          title: item.originalTitle ?? item.title,
          summary: (item.originalSummary ?? item.summaryText) || undefined
        }))
      })
      .then((res) => {
        if (cancelled || !res || !res.ok) return
        const next: Record<
          string,
          {
            translatedTitle: string
            translatedSummary: string | null
            originalTitle: string
            originalSummary: string | null
          }
        > = {}
        for (const row of res.data) {
          next[row.id] = {
            translatedTitle: row.translatedTitle,
            translatedSummary: row.translatedSummary,
            originalTitle: row.originalTitle,
            originalSummary: row.originalSummary
          }
        }
        setLiveTranslations(next)
      })
    return () => {
      cancelled = true
    }
  }, [intelItems, locale])

  // Lazy fetch: only pull RSS news/feeds or KOL/13F snapshots when the user visits those tabs.
  useEffect(() => {
    if (activeTab === 'news' && loadedNewsScopeRef.current !== intelFetchScopeKey) {
      loadedNewsScopeRef.current = intelFetchScopeKey
      void loadIntelFeeds()
      void loadIntelItems({ limit: 120 })
    }
    if (activeTab === 'kol' && loadedKolScopeRef.current !== intelFetchScopeKey) {
      loadedKolScopeRef.current = intelFetchScopeKey
      void loadKolPortfolios()
    }
  }, [activeTab, intelFetchScopeKey, loadIntelFeeds, loadIntelItems, loadKolPortfolios])

  useEffect(() => {
    if (kolPortfolios.length === 0) {
      setSelectedKolId(null)
      return
    }
    if (!selectedKolId || !kolPortfolios.some((p) => p.id === selectedKolId)) {
      setSelectedKolId(kolPortfolios[0].id)
    }
  }, [kolPortfolios, selectedKolId])

  const filteredNews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return intelItems.filter((item) => {
      if (regionFilter !== 'all' && item.region !== regionFilter) return false
      if (matchedOnly && item.matchedSymbols.length === 0) return false
      if (q) {
        const haystack = [item.title, item.summaryText, item.feedName, ...item.matchedSymbols]
          .map(ledgerText).join(' ').toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [intelItems, ledgerText, matchedOnly, regionFilter, searchQuery])

  const selectedKol: KolPortfolioRecord | null = useMemo(
    () => kolPortfolios.find((p) => p.id === selectedKolId) ?? null,
    [kolPortfolios, selectedKolId]
  )

  const enabledFeedsCount = useMemo(
    () => intelFeeds.filter((f) => f.enabled).length,
    [intelFeeds]
  )

  const handleRefreshFeeds = async () => {
    if (intelFeeds.length > 0 && enabledFeedsCount === 0) {
      pushToast({
        tone: 'warn',
        title: t('noEnabledFeeds', {
          defaultValue: 'No enabled news feeds yet — enable preset feeds in one click.'
        })
      })
      return
    }
    const res = await refreshIntelFeeds({ force: true })
    if (!res) return
    if (!res.ok) {
      pushToast({ tone: 'danger', title: t('refreshNewsError'), description: res.message })
      return
    }
    if (res.data.offlineMode) {
      pushToast({ tone: 'warn', title: t('offlineNews') })
      return
    }
    if (res.data.refreshedCount === 0 && res.data.failedCount > 0) {
      pushToast({
        tone: 'warn',
        title: t('refreshAllFailed', {
          failed: res.data.failedCount,
          defaultValue: '{{failed}} news feeds could not be reached; check network or proxy'
        })
      })
      return
    }
    pushToast({
      tone: 'ok',
      title: t('refreshedNews', { feeds: res.data.refreshedCount, stories: res.data.newItemCount })
    })
  }

  const handleEnablePresetFeeds = async () => {
    if (seedingPresets) return
    setSeedingPresets(true)
    setRssError(null)
    try {
      const disabledFeeds = intelFeeds.filter((f) => !f.enabled)
      if (disabledFeeds.length > 0) {
        for (const feed of disabledFeeds) {
          await toggleIntelFeed({ id: feed.id, enabled: true })
        }
      } else if (intelFeeds.length === 0) {
        const presetFeeds: ReadonlyArray<{
          name: string
          url: string
          region: IntelRegion
          licenseNote: string
        }> = [
          {
            name: 'Yahoo Finance · Top News',
            url: 'https://finance.yahoo.com/news/rssindex',
            region: 'global',
            licenseNote:
              'Yahoo Finance public RSS headlines; plain-text title & summary only, link opens original source.'
          },
          {
            name: 'U.S. BLS · CPI News Releases',
            url: 'https://www.bls.gov/feed/cpi.rss',
            region: 'global',
            licenseNote: 'U.S. Bureau of Labor Statistics public domain official macro RSS feed.'
          },
          {
            name: 'Federal Reserve · Press Releases',
            url: 'https://www.federalreserve.gov/feeds/press_all.xml',
            region: 'global',
            licenseNote: 'Federal Reserve public official press release RSS feed.'
          }
        ]
        for (const preset of presetFeeds) {
          await addCustomIntelFeed(preset)
        }
      }
      await loadIntelFeeds()
      const res = await refreshIntelFeeds({ force: true })
      await loadIntelItems({ limit: 120 })
      if (res && res.ok) {
        pushToast({
          tone: res.data.refreshedCount > 0 ? 'ok' : 'warn',
          title:
            res.data.refreshedCount > 0
              ? t('refreshedNews', {
                  feeds: res.data.refreshedCount,
                  stories: res.data.newItemCount
                })
              : t('presetFeedsAddedOffline', {
                  defaultValue: 'Preset news feeds enabled; refresh again once online.'
                })
        })
      }
    } finally {
      setSeedingPresets(false)
    }
  }

  const handleAddFeed = async (e: React.FormEvent) => {
    e.preventDefault()
    setRssError(null)
    if (!newFeedName.trim() || !newFeedUrl.trim()) {
      setRssError(t('feedRequired'))
      return
    }
    if (!newFeedUrl.trim().toLowerCase().startsWith('https://')) {
      setRssError(t('feedHttps'))
      return
    }
    setAddingFeed(true)
    try {
      const res = await addCustomIntelFeed({
        name: newFeedName.trim(),
        url: newFeedUrl.trim(),
        region: newFeedRegion,
        licenseNote: t('feedLicense')
      })
      if (!res) return
      if (!res.ok) {
        setRssError(res.message)
        return
      }
      setNewFeedName('')
      setNewFeedUrl('')
      pushToast({ tone: 'ok', title: t('feedAdded', { name: res.data.name }) })
    } finally {
      setAddingFeed(false)
    }
  }

  const handleToggleFeed = async (feed: IntelFeedSourceRecord) => {
    const res = await toggleIntelFeed({ id: feed.id, enabled: !feed.enabled })
    if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('toggleError'), description: res.message })
    }
  }

  const handleDeleteFeed = async (feed: IntelFeedSourceRecord) => {
    const res = await deleteIntelFeed(feed.id)
    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('feedRemoved', { name: feed.name }) })
    } else if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('feedDeleteError'), description: res.message })
    }
  }

  const handleRefresh13f = async () => {
    const res = await refreshSec13f()
    if (!res) return
    if (!res.ok) {
      pushToast({ tone: 'danger', title: t('filingError'), description: res.message })
      return
    }
    pushToast({
      tone: res.data.offlineMode ? 'warn' : 'ok',
      title: res.data.offlineMode
        ? t('offlineFilings')
        : t('filingsUpdated', { total: res.data.updatedCount })
    })
  }

  const handleImportKol = async (e: React.FormEvent) => {
    e.preventDefault()
    setKolImportError(null)
    if (!kolName.trim() || !kolRawText.trim()) {
      setKolImportError(t('templateRequired'))
      return
    }
    setImportingKol(true)
    try {
      const res = await importCustomKol({
        name: kolName.trim(),
        rawText: kolRawText.trim(),
        disclosedAt: kolDisclosedAt.trim() || undefined,
        weightScopeNote: kolWeightNote.trim() || t('defaultScope')
      })
      if (!res) return
      if (!res.ok) {
        setKolImportError(res.message)
        return
      }
      setSelectedKolId(res.data.id)
      setKolDialogOpen(false)
      setKolName('')
      setKolRawText('')
      pushToast({ tone: 'ok', title: t('templateAdded', { name: res.data.name, total: res.data.holdings.length }) })
    } finally {
      setImportingKol(false)
    }
  }

  const handleDeleteKol = async (p: KolPortfolioRecord) => {
    const res = await deleteKolPortfolio(p.id)
    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('templateRemoved', { name: ledgerText(p.name) }) })
    } else if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('templateDeleteError'), description: res.message })
    }
  }

  const handleRunSimulation = async () => {
    if (!selectedKol) return
    setSimError(null)
    let budgetMinor = 0
    try {
      budgetMinor = toMinorUnits(budgetDraft.replace(/,/g, '').trim(), baseCurrency)
    } catch {
      setSimError(t('invalidBudget'))
      return
    }
    if (!Number.isSafeInteger(budgetMinor) || budgetMinor <= 0) {
      setSimError(t('positiveBudget'))
      return
    }
    const feeBps = Number.parseInt(feeBpsDraft, 10)
    if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 500) {
      setSimError(t('invalidFee'))
      return
    }
    const res = await simulateKolPortfolio({
      kolPortfolioId: selectedKol.id,
      budgetBaseMinor: budgetMinor,
      feeBps
    })
    if (res && !res.ok) {
      setSimError(res.message)
    }
  }

  return (
    <div className="fv-page-container flex flex-col gap-3.5 px-4 py-4 lg:px-6 2xl:px-8">
      {/* Header Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1
            className="m-0 text-[20px] font-semibold tracking-[-0.02em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('title')}
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {showKolTab ? t('subtitle') : t('subtitleCore')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openModal('share_card')}
            className="fv-btn"
          >
            <ImageDown size={14} strokeWidth={1.85} />
            <span>{t('share')}</span>
          </button>
        </div>
      </div>

      {/* MANDATORY TOP DISCLAIMER BANNER (Always visible, never dismissible, calm matte surface) */}
      <div
        role="note"
        aria-label={t('disclaimerLabel')}
        className="flex items-start gap-2.5 rounded-[10px] border px-4 py-2.5 text-[12px]"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-secondary)'
        }}
      >
        <AlertTriangle
          size={14.5}
          strokeWidth={1.85}
          className="mt-0.5 shrink-0"
          style={{ color: 'var(--status-warn)' }}
        />
        <span className="leading-[1.5]">
          {showKolTab
            ? t('disclaimer')
            : t('disclaimerCore', {
                defaultValue:
                  'For reference only and not investment advice. External news and local analysis outputs carry latency and scope limitations.'
              })}
        </span>
      </div>

      {/* Progressive-Disclosure Calm Segmented Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={t('tabs')}
          className="fv-segmented flex-wrap"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'decision'}
            data-active={activeTab === 'decision' ? 'true' : 'false'}
            data-intel-tab="decision"
            onClick={() => setActiveTab('decision')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <Bot size={13.5} strokeWidth={1.8} />
            <span>{t('workbench')}</span>
            {researchReports.length > 0 ? (
              <span
                className="font-mono-num text-[11px]"
                style={{ color: activeTab === 'decision' ? 'var(--accent)' : 'var(--ink-muted)' }}
              >
                {researchReports.length}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'kline'}
            data-active={activeTab === 'kline' ? 'true' : 'false'}
            data-intel-tab="kline"
            data-testid="intel-kline-tab"
            onClick={() => setActiveTab('kline')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <TrendingUp size={13.5} strokeWidth={1.8} />
            <span>{t('v1:publicKline.tabLabel')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'radar'}
            data-active={activeTab === 'radar' ? 'true' : 'false'}
            data-intel-tab="radar"
            data-testid="intel-radar-tab"
            onClick={() => setActiveTab('radar')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <Compass size={13.5} strokeWidth={1.8} />
            <span>{t('v1:marketRadar.tabLabel')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'breadth'}
            data-active={activeTab === 'breadth' ? 'true' : 'false'}
            data-intel-tab="breadth"
            onClick={() => setActiveTab('breadth')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <BarChart3 size={13.5} strokeWidth={1.8} />
            <span>{t('breadthTab')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'news'}
            data-active={activeTab === 'news' ? 'true' : 'false'}
            data-intel-tab="news"
            onClick={() => setActiveTab('news')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <Newspaper size={13.5} strokeWidth={1.8} />
            <span>{t('newsTab')}</span>
            {intelItems.length > 0 ? (
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {intelItems.length}
              </span>
            ) : null}
          </button>

          {showQuantTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'quant'}
              data-active={activeTab === 'quant' ? 'true' : 'false'}
              data-intel-tab="quant"
              onClick={() => setActiveTab('quant')}
              className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
            >
              <Cpu size={13.5} strokeWidth={1.8} />
              <span>{t('quantTab')}</span>
            </button>
          ) : null}

          {showKolTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'kol'}
              data-active={activeTab === 'kol' ? 'true' : 'false'}
              data-intel-tab="kol"
              onClick={() => setActiveTab('kol')}
              className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
            >
              <Building2 size={13.5} strokeWidth={1.8} />
              <span>{t('sandboxTab')}</span>
              {kolPortfolios.length > 0 ? (
                <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {kolPortfolios.length}
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      </div>

      {/* TAB 0: Local Agent Decision Workbench (Zero API Key) */}
      {activeTab === 'decision' ? <AgentDecisionWorkbench embeddedInTab /> : null}

      {/* TAB 0b: Free Public Quotes & Multi-Timeframe K-Line Workbench */}
      {activeTab === 'kline' ? (
        <PublicQuoteAndKlineWorkbench initialTarget={radarSelectedKlineTarget} />
      ) : null}

      {/* TAB 0c: Market Radar (US Indices/Futures, Fear & Greed, 94-Stock Heatmap, 10 Concepts, Monthly Matrix, 13F/Congress/Insider) */}
      {activeTab === 'radar' ? (
        <MarketRadarPanel
          onOpenSymbolKline={(target) => {
            setRadarSelectedKlineTarget(target)
            setActiveTab('kline')
          }}
        />
      ) : null}

      {/* TAB 1: Market Breadth & Sector Board Rankings */}
      {activeTab === 'breadth' ? <MarketBreadthPanel /> : null}

      {/* TAB 2 (Advanced): Zero-LLM Quant Lab */}
      {activeTab === 'quant' ? <QuantLabPanel /> : null}

      {/* TAB 3: News & Local Holding Association */}
      {activeTab === 'news' ? (
        <div className="space-y-4">
          <FlashNews48hPanel />
          {/* Toolbar */}
          <div className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="fv-segmented">
                {(
                  [
                    { id: 'all', label: t('allNews') },
                    { id: 'cn', label: t('china') },
                    { id: 'global', label: t('global') }
                  ] as const
                ).map((pill) => {
                  const active = regionFilter === pill.id && !matchedOnly
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      data-active={active ? 'true' : 'false'}
                      aria-pressed={active}
                      onClick={() => {
                        setRegionFilter(pill.id)
                        setMatchedOnly(false)
                      }}
                      className="fv-segmented-btn"
                    >
                      {pill.label}
                    </button>
                  )
                })}
              </div>

              <button
                type="button"
                aria-pressed={matchedOnly}
                onClick={() => setMatchedOnly((v) => !v)}
                className="fv-btn !h-7"
                style={
                  matchedOnly
                    ? {
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--accent-border)',
                        color: 'var(--accent)'
                      }
                    : undefined
                }
              >
                <span>{t('matched')}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  size={13}
                  strokeWidth={1.75}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                  style={{ color: 'var(--ink-muted)' }}
                />
                <input
                  type="text"
                  aria-label={t('searchNews')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('searchHint')}
                  className="fv-input !h-7 w-[220px] !pl-8 !text-[12px]"
                />
              </div>

              <button
                type="button"
                disabled={refreshingIntel}
                onClick={() => void handleRefreshFeeds()}
                className="fv-btn !h-7"
              >
                <RefreshCw
                  size={12.5}
                  strokeWidth={1.8}
                  className={refreshingIntel ? 'fv-spin' : ''}
                />
                <span>{refreshingIntel ? t('refreshing') : t('refreshNews')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRssError(null)
                  setRssDialogOpen(true)
                }}
                className="fv-btn !h-7"
              >
                <Rss size={12.5} strokeWidth={1.8} />
                <span>{t('manageFeeds', { total: intelFeeds.length })}</span>
              </button>
            </div>
          </div>

          {/* News List (Strictly Plain-Text, Zero Embedded HTML or Remote Images) */}
          <div className="fv-panel overflow-hidden">
            {loadingIntel && filteredNews.length === 0 ? (
              <div className="px-4 py-12 text-center text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('loadingNews')}
              </div>
            ) : filteredNews.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Newspaper size={20} strokeWidth={1.75} />}
                  title={
                    enabledFeedsCount === 0
                      ? t('noEnabledFeedsTitle', {
                          defaultValue: 'No Active Financial News Feeds'
                        })
                      : t('noNews')
                  }
                  description={
                    enabledFeedsCount === 0
                      ? t('noEnabledFeedsDesc', {
                          defaultValue:
                            'Add built-in zero-API-key financial news RSS feeds with one click to start receiving market headlines.'
                        })
                      : t('noNewsHint')
                  }
                  action={
                    enabledFeedsCount === 0 ? (
                      <button
                        type="button"
                        data-testid="intel-add-preset-feeds-btn"
                        disabled={seedingPresets || refreshingIntel}
                        onClick={() => void handleEnablePresetFeeds()}
                        className="fv-btn fv-btn-primary"
                      >
                        <Rss size={13.5} strokeWidth={1.85} />
                        <span>
                          {seedingPresets
                            ? t('addingPresets', { defaultValue: 'Enabling preset feeds...' })
                            : t('addPresetFeedsBtn', {
                                defaultValue: 'Add Built-In News Feeds (1-Click)'
                              })}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={refreshingIntel}
                        onClick={() => void handleRefreshFeeds()}
                        className="fv-btn fv-btn-primary"
                      >
                        <RefreshCw size={13.5} strokeWidth={1.85} />
                        <span>{t('refreshNow')}</span>
                      </button>
                    )
                  }
                />
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {filteredNews.map((item) => {
                  const tr = liveTranslations[item.id]
                  const displayTitle = tr?.translatedTitle ?? item.translatedTitle ?? item.title
                  const displaySummary =
                    tr?.translatedSummary ?? item.translatedSummary ?? item.summaryText
                  const originalTitle = tr?.originalTitle ?? item.originalTitle ?? item.title
                  const originalSummary =
                    tr?.originalSummary ?? item.originalSummary ?? item.summaryText
                  const hasOriginalDiff =
                    originalTitle.trim() !== displayTitle.trim() ||
                    Boolean(originalSummary && displaySummary && originalSummary.trim() !== displaySummary.trim())
                  const showOriginal = Boolean(expandedOriginalIds[item.id])
                  return (
                  <article
                    key={item.id}
                    className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h2
                          className="m-0 text-[13.5px] font-semibold leading-[1.4]"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {ledgerText(displayTitle)}
                        </h2>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <Badge tone="neutral">{systemText(item.feedName)}</Badge>
                          <Badge tone={item.region === 'cn' ? 'accent' : 'ok'}>
                            {item.region === 'cn' ? t('china') : t('global')}
                          </Badge>
                          <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                            {formatIsoShort(item.publishedAt)}
                          </span>
                          {item.matchedSymbols.map((sym) => (
                            <Badge key={sym} tone="warn">
                              {t('related', { symbol: sym })}
                            </Badge>
                          ))}
                          {hasOriginalDiff ? (
                            <button
                              type="button"
                              data-testid={`intel-toggle-original-${item.id}`}
                              onClick={() =>
                                setExpandedOriginalIds((prev) => ({
                                  ...prev,
                                  [item.id]: !prev[item.id]
                                }))
                              }
                              className="rounded px-1.5 py-0.5 text-[10.5px] font-medium underline-offset-2 hover:underline"
                              style={{ color: 'var(--accent)' }}
                            >
                              {showOriginal
                                ? t('v1:translation.hideOriginal', { defaultValue: 'Hide original' })
                                : t('v1:translation.viewOriginal', { defaultValue: 'Original' })}
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {isSafeExternalUrl(item.linkUrl) ? (
                        <a
                          href={item.linkUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="fv-btn !h-7 shrink-0 !px-2.5 !text-[11.5px] no-underline"
                        >
                          <ExternalLink size={12} strokeWidth={1.8} />
                          <span>{t('sourceLink')}</span>
                        </a>
                      ) : null}
                    </div>

                    {displaySummary ? (
                      <p
                        className="m-0 text-[12.5px] leading-[1.5]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {ledgerText(displaySummary)}
                      </p>
                    ) : null}

                    {hasOriginalDiff && showOriginal ? (
                      <div
                        data-testid={`intel-original-box-${item.id}`}
                        className="mt-1 rounded-[6px] border px-2.5 py-2 text-[11.5px] leading-[1.45]"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <div className="font-medium">{originalTitle}</div>
                        {originalSummary ? <div className="mt-0.5">{originalSummary}</div> : null}
                      </div>
                    ) : null}
                  </article>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* TAB 2: SEC 13F & KOL Copy-Trade Sandbox */}
      {activeTab === 'kol' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left Portfolio List */}
          <div className="fv-panel flex flex-col overflow-hidden lg:col-span-4">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('portfolios')}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={refreshing13f}
                  onClick={() => void handleRefresh13f()}
                  className="fv-btn !h-7 !px-2 !text-[11.5px]"
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.8}
                    className={refreshing13f ? 'fv-spin' : ''}
                  />
                  <span>{t('refresh13f')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setKolImportError(null)
                    setKolDialogOpen(true)
                  }}
                  className="fv-btn !h-7 !px-2 !text-[11.5px]"
                >
                  <Upload size={12} strokeWidth={1.8} />
                  <span>{t('importTemplate')}</span>
                </button>
              </div>
            </div>

            {kolPortfolios.length === 0 ? (
              <div className="p-5 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('noTemplates')}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {kolPortfolios.map((p) => {
                  const active = p.id === selectedKolId
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 px-3.5 py-2.5 transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--bg-active)' : 'transparent'
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedKolId(p.id)
                          setSimError(null)
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate text-[13px] font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {ledgerText(p.name)}
                          </span>
                          <Badge tone={p.sourceKind === 'sec_13f' ? 'accent' : 'neutral'}>
                            {p.sourceKind === 'sec_13f' ? 'SEC 13F' : t('customTemplate')}
                          </Badge>
                        </div>
                        <div
                          className="mt-0.5 flex flex-wrap items-center gap-2 font-mono-num text-[11px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {p.reportPeriod ? <span>{t('reportingPeriod', { period: p.reportPeriod })}</span> : null}
                          <span>{t('disclosed', { date: p.disclosedAt })}</span>
                          <span>{t('holdingsTotal', { total: p.holdings.length })}</span>
                        </div>
                      </button>

                      {p.sourceKind === 'custom_template' ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteKol(p)}
                          className="fv-icon-btn !h-6 !w-6 shrink-0"
                          aria-label={t('deleteNamedTemplate', { name: ledgerText(p.name) })}
                          title={t('deleteTemplate')}
                        >
                          <Trash2 size={12.5} strokeWidth={1.75} />
                        </button>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Right Detail & Sandbox */}
          <div className="space-y-4 lg:col-span-8">
            {!selectedKol ? (
              <div className="fv-panel p-8">
                <EmptyState
                  icon={<Building2 size={20} strokeWidth={1.75} />}
                  title={t('choosePortfolio')}
                  description={t('chooseHint')}
                />
              </div>
            ) : (
              <>
                {/* Selected Portfolio Detail */}
                <section className="fv-panel overflow-hidden">
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2
                          className="m-0 text-[14px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {ledgerText(selectedKol.name)}
                        </h2>
                        <Badge tone={selectedKol.sourceKind === 'sec_13f' ? 'accent' : 'neutral'}>
                          {selectedKol.sourceKind === 'sec_13f' ? t('secFiling') : t('userTemplate')}
                        </Badge>
                        {selectedKol.reportPeriod ? (
                          <Badge tone="neutral">{t('reportingPeriod', { period: selectedKol.reportPeriod })}</Badge>
                        ) : null}
                        <Badge tone="neutral">{t('disclosureDate', { date: selectedKol.disclosedAt })}</Badge>
                      </div>
                      <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('weights', {
                          note: selectedKol.weightScopeNote === tShared(locale === 'en' ? 'zh-CN' : 'en', 'market:defaultScope')
                            ? t('defaultScope')
                            : systemText(selectedKol.weightScopeNote)
                        })}
                      </p>
                    </div>

                    {isSafeExternalUrl(selectedKol.sourceUrl) ? (
                      <a
                        href={selectedKol.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="fv-btn !h-7 !text-[11.5px] no-underline"
                      >
                        <ExternalLink size={12} strokeWidth={1.8} />
                        <span>{t('disclosureLink')}</span>
                      </a>
                    ) : null}
                  </div>

                  <div className="max-h-[260px] overflow-auto">
                    <table className="w-full border-collapse text-[12.5px]">
                      <thead>
                        <tr
                          className="border-b text-left text-[11.5px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--ink-muted)'
                          }}
                        >
                          <th className="px-4 py-2 font-medium">{t('symbol')}</th>
                          <th className="px-3 py-2 font-medium">{t('name')}</th>
                          <th className="px-3 py-2 text-right font-medium">{t('weight')}</th>
                          <th className="px-4 py-2 text-right font-medium">{t('change')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                        {selectedKol.holdings.map((h, idx) => {
                          const changeMeta = h.changeKind ? changeKindMeta[h.changeKind] : null
                          return (
                            <tr key={`${h.symbol}-${idx}`} className="hover:bg-[var(--bg-hover)]">
                              <td
                                className="px-4 py-2 font-mono-num font-medium"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {h.symbol}
                              </td>
                              <td className="px-3 py-2" style={{ color: 'var(--ink-secondary)' }}>
                                {ledgerText(h.name)}
                              </td>
                              <td
                                className="px-3 py-2 text-right font-mono-num whitespace-nowrap"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {formatBpsPct(h.weightBps)}
                              </td>
                              <td className="px-4 py-2 text-right">
                                {changeMeta ? (
                                  <Badge tone={changeMeta.tone}>{changeMeta.label}</Badge>
                                ) : (
                                  <span style={{ color: 'var(--ink-muted)' }}>--</span>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* One-Click Copy-Trade Sandbox */}
                <section className="fv-panel overflow-hidden">
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <div className="flex items-center gap-2">
                      <FlaskConical size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                      <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t('sandbox')}
                      </h3>
                    </div>
                    <Badge tone="warn">{t('simulationOnly')}</Badge>
                  </div>

                  <div className="space-y-4 p-4">
                    {simError ? (
                      <div
                        role="alert"
                        className="rounded-[6px] border px-3 py-2 text-[12px]"
                        style={{
                          backgroundColor: 'var(--status-danger-soft)',
                          borderColor: 'var(--status-danger-border)',
                          color: 'var(--status-danger)'
                        }}
                      >
                        {simError}
                      </div>
                    ) : null}

                    <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
                      <MaskedNumberInput
                        label={t('budget', { currency: baseCurrency })}
                        value={budgetDraft}
                        onChange={setBudgetDraft}
                        placeholder="100000"
                        prefix={baseCurrency}
                      />

                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="kol-fee-bps"
                          className="text-[12px] font-medium"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {t('fee')}
                        </label>
                        <input
                          id="kol-fee-bps"
                          type="number"
                          min={0}
                          max={500}
                          value={feeBpsDraft}
                          onChange={(e) => setFeeBpsDraft(e.target.value)}
                          className="fv-input font-mono-num"
                        />
                      </div>

                      <button
                        type="button"
                        disabled={simulatingKol}
                        onClick={() => void handleRunSimulation()}
                        className="fv-btn fv-btn-primary !h-8"
                      >
                        <Play size={13} strokeWidth={2} />
                        <span>{simulatingKol ? t('simulating') : t('simulate')}</span>
                      </button>
                    </div>

                    {kolSimulation && kolSimulation.kolPortfolioId === selectedKol.id ? (
                      <div className="space-y-3">
                        <div
                          className="grid grid-cols-1 divide-y rounded-[6px] border sm:grid-cols-3 sm:divide-x sm:divide-y-0"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-subtle)'
                          }}
                        >
                          <div className="px-3.5 py-2.5">
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('overlap')}
                            </div>
                            <div
                              className="mt-0.5 font-mono-num text-[18px] font-semibold"
                              style={{ color: 'var(--accent)' }}
                            >
                              {formatBpsPct(kolSimulation.overlapWithUserBps)}
                            </div>
                          </div>

                          <div className="px-3.5 py-2.5">
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('startBasis')}
                            </div>
                            <div
                              className="mt-0.5 text-[12.5px] font-medium"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {kolSimulation.startDateBasis === 'post_disclosure_next_tradable'
                                ? t('nextSession')
                                : t('importDate')}
                            </div>
                            <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('starts', { date: kolSimulation.simulationStartDate })}
                            </div>
                          </div>

                          <div className="px-3.5 py-2.5">
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('fixedBudget')}
                            </div>
                            <div
                              className="mt-0.5 font-mono-num text-[13px] font-semibold"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              <MaskedValue
                                value={formatMoney(kolSimulation.frozenBudgetBaseMinor, baseCurrency)}
                              />{' '}
                              · {kolSimulation.frozenFeeBps} bps
                            </div>
                          </div>
                        </div>

                        <div className="overflow-x-auto rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
                          <table className="w-full border-collapse text-[12px]">
                            <thead>
                              <tr
                                className="border-b text-left text-[11px]"
                                style={{
                                  borderColor: 'var(--border-hairline)',
                                  backgroundColor: 'var(--bg-subtle)',
                                  color: 'var(--ink-muted)'
                                }}
                              >
                                <th className="px-3 py-2 font-medium">{t('security')}</th>
                                <th className="px-3 py-2 text-right font-medium">{t('weight')}</th>
                                <th className="px-3 py-2 text-right font-medium">{t('myWeight')}</th>
                                <th className="px-3 py-2 text-right font-medium">{t('difference')}</th>
                                <th className="px-3 py-2 text-right font-medium">{t('allocation')}</th>
                                <th className="px-3 py-2 text-right font-medium">{t('estFee')}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                              {kolSimulation.comparisonRows.map((row) => (
                                <tr key={row.symbol} className="hover:bg-[var(--bg-hover)]">
                                  <td className="px-3 py-2">
                                    <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                      {row.symbol}
                                    </span>
                                    <span className="ml-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                                      {ledgerText(row.name)}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                                    {formatBpsPct(row.kolWeightBps)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                                    {formatBpsPct(row.userWeightBps)}
                                  </td>
                                  <td
                                    className="px-3 py-2 text-right font-mono-num whitespace-nowrap"
                                    style={{
                                      color:
                                        row.diffBps === 0
                                          ? 'var(--ink-muted)'
                                          : row.diffBps > 0
                                            ? 'var(--accent)'
                                            : 'var(--status-warn)'
                                    }}
                                  >
                                    {formatBpsPct(row.diffBps, true)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                                    <MaskedValue
                                      value={formatMoney(row.simulatedAllocBaseMinor, baseCurrency)}
                                    />
                                  </td>
                                  <td
                                    className="px-3 py-2 text-right font-mono-num whitespace-nowrap"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    <MaskedValue
                                      value={formatMoney(row.simulatedEstFeeMinor, baseCurrency)}
                                    />
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {kolSimulation.startDateBasis === 'post_disclosure_next_tradable'
                            ? tShared(locale, 'market:filingSimulation', {
                                date: selectedKol.disclosedAt, start: kolSimulation.simulationStartDate
                              })
                            : tShared(locale, 'market:localSimulation', { start: kolSimulation.simulationStartDate })}
                        </p>
                      </div>
                    ) : null}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* Manage RSS Feeds Dialog */}
      <Dialog
        open={rssDialogOpen}
        onClose={() => setRssDialogOpen(false)}
        title={t('rssHeading')}
        description={t('rssDetails')}
        widthClass="max-w-[700px]"
        footer={
          <button type="button" onClick={() => setRssDialogOpen(false)} className="fv-btn fv-btn-primary">
            {t('done')}
          </button>
        }
      >
        <div className="space-y-4">
          {rssError ? (
            <div
              role="alert"
              className="rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              {rssError}
            </div>
          ) : null}

          <form
            onSubmit={(e) => void handleAddFeed(e)}
            className="space-y-2.5 rounded-[6px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <Globe size={13.5} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
              <span>{t('newFeed')}</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
              <input
                aria-label={t('feedName')}
                value={newFeedName}
                onChange={(e) => setNewFeedName(e.target.value)}
                placeholder={t('feedExample')}
                className="fv-input sm:col-span-2"
              />
              <input
                aria-label={t('feedUrl')}
                value={newFeedUrl}
                onChange={(e) => setNewFeedUrl(e.target.value)}
                placeholder="https://example.com/rss.xml"
                className="fv-input font-mono-num sm:col-span-3"
              />
              <select
                aria-label={t('feedRegion')}
                value={newFeedRegion}
                onChange={(e) => setNewFeedRegion(e.target.value as IntelRegion)}
                className="fv-select"
              >
                <option value="cn">{t('china')}</option>
                <option value="global">{t('global')}</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('feedHint')}
              </span>
              <button type="submit" disabled={addingFeed} className="fv-btn fv-btn-primary !h-7">
                <Plus size={12.5} strokeWidth={2} />
                <span>{addingFeed ? t('adding') : t('addFeed')}</span>
              </button>
            </div>
          </form>

          {enabledFeedsCount === 0 ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <span>
                {t('noEnabledFeedsDesc', {
                  defaultValue:
                    'Add built-in zero-API-key financial news RSS feeds with one click to start receiving market headlines.'
                })}
              </span>
              <button
                type="button"
                disabled={seedingPresets}
                onClick={() => void handleEnablePresetFeeds()}
                className="fv-btn fv-btn-primary !h-7 !text-[11.5px]"
              >
                <Rss size={12.5} strokeWidth={1.85} />
                <span>
                  {seedingPresets
                    ? t('addingPresets', { defaultValue: 'Enabling preset feeds...' })
                    : t('addPresetFeedsBtn', {
                        defaultValue: 'Add Built-In News Feeds (1-Click)'
                      })}
                </span>
              </button>
            </div>
          ) : null}

          <div className="divide-y rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
            {intelFeeds.map((feed) => (
              <div
                key={feed.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px]"
                style={{ opacity: feed.enabled ? 1 : 0.6 }}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {feed.isBuiltin ? systemText(feed.name) : feed.name}
                    </span>
                    <Badge tone={feed.region === 'cn' ? 'accent' : 'ok'}>
                      {feed.region === 'cn' ? t('china') : t('global')}
                    </Badge>
                    <Badge tone="neutral">{feed.isBuiltin ? t('builtin') : t('custom')}</Badge>
                    {feed.pausedUntil ? <Badge tone="warn">{t('paused', { date: formatIsoShort(feed.pausedUntil) })}</Badge> : null}
                  </div>
                  <div className="truncate font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {feed.url}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                    <span>{t('lastSuccess', { date: formatIsoShort(feed.lastSuccessAt) })}</span>
                    {feed.lastError ? (
                      <span style={{ color: 'var(--status-danger)' }}>{t('feedError', { error: systemText(feed.lastError) })}</span>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleFeed(feed)}
                    className="fv-btn !h-6 !px-2 !text-[11px]"
                  >
                    {feed.enabled ? t('disable') : t('enable')}
                  </button>
                  {!feed.isBuiltin ? (
                    <button
                      type="button"
                      onClick={() => void handleDeleteFeed(feed)}
                      className="fv-icon-btn !h-6 !w-6"
                      aria-label={t('deleteFeedNamed', { name: feed.name })}
                      title={t('deleteFeed')}
                    >
                      <Trash2 size={12.5} strokeWidth={1.75} />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Dialog>

      {/* Import Custom KOL Template Dialog */}
      <Dialog
        open={kolDialogOpen}
        onClose={() => setKolDialogOpen(false)}
        title={t('importHeadingTemplate')}
        description={t('importInstructions')}
        widthClass="max-w-[600px]"
        footer={
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setKolDialogOpen(false)} className="fv-btn fv-btn-ghost">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="import-kol-form"
              disabled={importingKol}
              className="fv-btn fv-btn-primary"
            >
              <Upload size={13} strokeWidth={1.9} />
              <span>{importingKol ? t('importing') : t('submitTemplate')}</span>
            </button>
          </div>
        }
      >
        <form id="import-kol-form" onSubmit={(e) => void handleImportKol(e)} className="space-y-3">
          {kolImportError ? (
            <div
              role="alert"
              className="rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              {kolImportError}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="kol-name-input" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('templateName')}
              </label>
              <input
                id="kol-name-input"
                value={kolName}
                onChange={(e) => setKolName(e.target.value)}
                placeholder={t('templateExample')}
                className="fv-input"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="kol-date-input" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('dateDisclosed')}
              </label>
              <input
                id="kol-date-input"
                type="date"
                value={kolDisclosedAt}
                onChange={(e) => setKolDisclosedAt(e.target.value)}
                className="fv-input font-mono-num"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="kol-note-input" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('weightingMethod')}
            </label>
            <input
              id="kol-note-input"
              value={kolWeightNote}
              onChange={(e) => setKolWeightNote(e.target.value)}
              className="fv-input"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="kol-raw-textarea" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('weightRows')}
            </label>
            <textarea
              id="kol-raw-textarea"
              rows={6}
              spellCheck={false}
              value={kolRawText}
              onChange={(e) => setKolRawText(e.target.value)}
              placeholder={t('csvExample')}
              className="w-full rounded-[6px] border p-2.5 font-mono-num text-[12px] leading-[1.45] outline-none"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--ink-primary)'
              }}
            />
          </div>
        </form>
      </Dialog>
    </div>
  )
}
