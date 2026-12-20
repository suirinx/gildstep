import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeftRight,
  Bell,
  BookOpen,
  Briefcase,
  Building2,
  ClipboardCheck,
  Cpu,
  Eye,
  EyeOff,
  FileSearch,
  Flame,
  Globe,
  Grid2x2,
  ImageDown,
  LayoutDashboard,
  Lock,
  Moon,
  Newspaper,
  PieChart,
  Plus,
  RefreshCw,
  Repeat,
  Scale,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  TrendingUp,
  Wallet
} from 'lucide-react'
import { scoreInstrumentMatch } from '@shared/engine/instrumentSearch'
import { matchesPinyinQuery, toPinyinFull, toPinyinInitials } from '@shared/engine/pinyinSearch'
import { getMarketLabels } from '@shared/engine/riskExposure'
import { useLedgerText, useSystemText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { formatShortcutLabel } from '../../utils/platform'
import { Badge } from './Badge'

interface CommandEntry {
  id: string
  kind: 'command' | 'instrument' | 'index'
  group: string
  label: string
  symbol?: string
  marketBadge?: string
  keywords: string
  shortcut?: string
  icon: typeof Search
  searchCandidate?: {
    symbol: string
    name: string
    market?: import('@shared/types/domain').Market | null
    aliases?: string[]
  }
  run: () => void
}

function scoreStaticCommand(entry: CommandEntry, q: string): number {
  const label = entry.label.toLowerCase()
  const keywords = entry.keywords.toLowerCase()
  const group = entry.group.toLowerCase()
  if (label === q) return 750
  if (label.startsWith(q)) return 650
  if (keywords.split(/\s+/).includes(q)) return 600
  if (label.includes(q)) return 460
  if (keywords.includes(q)) return 430
  if (group.includes(q)) return 320
  if (matchesPinyinQuery(entry.label, q) || matchesPinyinQuery(entry.keywords, q)) return 360
  return 0
}

export function CommandPaletteModal() {
  const { t } = useTranslation('shell')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])

  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const openModal = useAppStore((s) => s.openModal)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const setViewScope = useAppStore((s) => s.setViewScope)
  const setDisplayCurrency = useAppStore((s) => s.setDisplayCurrency)
  const togglePrivacyBlur = useAppStore((s) => s.togglePrivacyBlur)
  const toggleColorConvention = useAppStore((s) => s.toggleColorConvention)
  const setThemeMode = useAppStore((s) => s.setThemeMode)
  const refreshQuotesNow = useAppStore((s) => s.refreshQuotesNow)
  const lockApp = useAppStore((s) => s.lockApp)
  const switchProfile = useAppStore((s) => s.switchProfile)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const openDataDoctor = useAppStore((s) => s.openDataDoctor)
  const openMarketIntelTab = useAppStore((s) => s.openMarketIntelTab)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const aiDrawerOpen = useAppStore((s) => s.aiDrawerOpen)
  const toggleAiDrawer = useAppStore((s) => s.toggleAiDrawer)
  const loadBenchmarkPulse = useAppStore((s) => s.loadBenchmarkPulse)

  const security = useAppStore((s) => s.security)
  const resolvedTheme = useAppStore((s) => s.resolvedTheme)
  const activeProfile = useAppStore((s) => s.activeProfile)
  const assets = useAppStore((s) => s.assets)
  const watchlistItems = useAppStore((s) => s.watchlistItems)
  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)

  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const pulseRequestedRef = useRef(false)

  const open = activeModal === 'command_palette'

  useEffect(() => {
    if (open) {
      setQuery('')
      setSelectedIndex(0)
      window.setTimeout(() => inputRef.current?.focus(), 0)
      if (benchmarkPulse.length === 0 && !pulseRequestedRef.current) {
        pulseRequestedRef.current = true
        void loadBenchmarkPulse()
      }
    }
  }, [open, benchmarkPulse.length, loadBenchmarkPulse])

  const staticCommands = useMemo<CommandEntry[]>(() => {
    const items: CommandEntry[] = [
      {
        id: 'nav-overview',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.overview'),
        keywords: t('commands.overviewKeywords'),
        icon: LayoutDashboard,
        run: () => setActiveView('overview')
      },
      {
        id: 'nav-holdings',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.holdings'),
        keywords: t('commands.holdingsKeywords'),
        icon: Briefcase,
        run: () => setActiveView('holdings')
      },
      {
        id: 'nav-market',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('v1:nav.market'),
        keywords: 'market hangqing index nasdaq heatmap fear greed watchlist',
        icon: Globe,
        run: () => setActiveView('market')
      },
      {
        id: 'nav-tools',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('v1:nav.tools'),
        keywords: 'tools gengduo gongju hub settings sync backup',
        icon: Grid2x2,
        run: () => setActiveView('tools')
      },
      {
        id: 'act-find-fund',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('v1:r5b23.moreTools.itemFindFund'),
        keywords: 'find fund search stock etf add holding ocr',
        icon: Search,
        run: () => openModal('find_fund', { initialTab: 'search' })
      },
      {
        id: 'nav-composition',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('v1:r5b23.composition.title'),
        keywords: 'composition chicang goucheng donut concentration allocation',
        icon: PieChart,
        run: () => navigateToViewTab('holdings', 'composition')
      },
      {
        id: 'nav-rebalance',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.rebalance'),
        keywords: t('commands.rebalanceKeywords'),
        icon: Scale,
        run: () => setActiveView('rebalance')
      },
      {
        id: 'nav-obligations',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.obligations'),
        keywords: t('commands.obligationsKeywords'),
        icon: Repeat,
        run: () => setActiveView('obligations')
      },
      {
        id: 'nav-journal',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.journal'),
        keywords: t('commands.journalKeywords'),
        icon: BookOpen,
        run: () => setActiveView('journal')
      },
      {
        id: 'nav-alerts',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.alerts'),
        keywords: t('commands.alertsKeywords'),
        icon: Bell,
        run: () => setActiveView('alerts')
      },
      {
        id: 'nav-intel',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.intel'),
        keywords: t('commands.intelKeywords'),
        icon: Newspaper,
        run: () => setActiveView('intel')
      },
      {
        id: 'nav-quant-lab',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.quantLab', { defaultValue: 'Open Zero-LLM Quant Lab' }),
        keywords: `${t('intel:quantTab')} quant lab screener etf rotation backtest strategy`,
        icon: Cpu,
        run: () => openMarketIntelTab('quant')
      },
      {
        id: 'nav-kol-sandbox',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.kolSandbox', { defaultValue: 'Open 13F & KOL Sandbox' }),
        keywords: `${t('intel:sandboxTab')} 13f sec kol sandbox guru institutional`,
        icon: Building2,
        run: () => openMarketIntelTab('kol')
      },
      {
        id: 'nav-short-term',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.short_term'),
        keywords: `${t('nav.short_term')} short term auto trade cyq lhb paper limit up`,
        icon: Flame,
        run: () => setActiveView('short_term')
      },
      {
        id: 'nav-settings',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.settings'),
        keywords: t('commands.settingsKeywords'),
        icon: Settings,
        run: () => setActiveView('settings')
      },
      {
        id: 'act-data-doctor',
        kind: 'command',
        group: t('commands.navigation'),
        label: t('commands.doctor'),
        keywords: t('commands.doctorKeywords'),
        icon: Activity,
        run: () => openDataDoctor()
      },
      {
        id: 'act-trade',
        kind: 'command',
        group: t('commands.entry'),
        label: t('commands.trade'),
        keywords: t('commands.tradeKeywords'),
        shortcut: 'N',
        icon: Plus,
        run: () => openModal('quick_transaction')
      },
      {
        id: 'act-quick-checkin',
        kind: 'command',
        group: t('commands.entry'),
        label: t('commands.review'),
        keywords: t('commands.reviewKeywords'),
        icon: ClipboardCheck,
        run: () => openModal('quick_checkin')
      },
      {
        id: 'act-calibrate',
        kind: 'command',
        group: t('commands.entry'),
        label: t('commands.adjust'),
        keywords: t('commands.adjustKeywords'),
        icon: SlidersHorizontal,
        run: () => openModal('calibration')
      },
      {
        id: 'act-repayment',
        kind: 'command',
        group: t('commands.entry'),
        label: t('commands.repay'),
        keywords: t('commands.repayKeywords'),
        icon: Wallet,
        run: () => openModal('repayment')
      },
      {
        id: 'act-refresh-quotes',
        kind: 'command',
        group: t('commands.entry'),
        label: t('commands.refresh'),
        keywords: t('commands.refreshKeywords'),
        shortcut: 'R',
        icon: RefreshCw,
        run: () => void refreshQuotesNow()
      },
      {
        id: 'act-share-card',
        kind: 'command',
        group: t('commands.display'),
        label: t('commands.share'),
        keywords: t('commands.shareKeywords'),
        icon: ImageDown,
        run: () => openModal('share_card')
      },
      {
        id: 'view-net-worth',
        kind: 'command',
        group: t('commands.display'),
        label: t('commands.netWorth'),
        keywords: t('commands.netWorthKeywords'),
        icon: Wallet,
        run: () => setViewScope('net_worth')
      },
      {
        id: 'view-investment',
        kind: 'command',
        group: t('commands.display'),
        label: t('commands.portfolio'),
        keywords: t('commands.portfolioKeywords'),
        icon: Briefcase,
        run: () => setViewScope('investment')
      },
      {
        id: 'curr-cny',
        kind: 'command',
        group: t('commands.display'),
        label: t('commands.cny'),
        keywords: t('commands.cnyKeywords'),
        icon: Globe,
        run: () => void setDisplayCurrency('CNY')
      },
      {
        id: 'curr-usd',
        kind: 'command',
        group: t('commands.display'),
        label: t('commands.usd'),
        keywords: t('commands.usdKeywords'),
        icon: Globe,
        run: () => void setDisplayCurrency('USD')
      },
      {
        id: 'curr-hkd',
        kind: 'command',
        group: t('commands.display'),
        label: t('commands.hkd'),
        keywords: t('commands.hkdKeywords'),
        icon: Globe,
        run: () => void setDisplayCurrency('HKD')
      },
      {
        id: 'toggle-ai-drawer',
        kind: 'command',
        group: t('commands.display'),
        label: aiDrawerOpen
          ? t('commands.closeAiDrawer', { defaultValue: 'Close Local AI Copilot Drawer' })
          : t('commands.openAiDrawer', { defaultValue: 'Open Local AI Copilot Drawer' }),
        keywords: `${t('aiDrawer.title', { defaultValue: 'Local AI Copilot' })} ai copilot drawer assistant codex claude agy`,
        shortcut: formatShortcutLabel('I'),
        icon: Sparkles,
        run: () => toggleAiDrawer()
      },
      {
        id: 'toggle-privacy',
        kind: 'command',
        group: t('commands.display'),
        label: security.privacyBlur ? t('commands.show') : t('commands.hide'),
        keywords: t('commands.showKeywords'),
        shortcut: 'P',
        icon: security.privacyBlur ? Eye : EyeOff,
        run: () => void togglePrivacyBlur()
      },
      {
        id: 'toggle-theme',
        kind: 'command',
        group: t('commands.display'),
        label: resolvedTheme === 'dark' ? t('commands.light') : t('commands.dark'),
        keywords: t('commands.lightKeywords'),
        icon: resolvedTheme === 'dark' ? Sun : Moon,
        run: () => void setThemeMode(resolvedTheme === 'dark' ? 'light' : 'dark')
      },
      {
        id: 'toggle-color-conv',
        kind: 'command',
        group: t('commands.display'),
        label: t('commands.colors'),
        keywords: t('commands.colorsKeywords'),
        icon: ArrowLeftRight,
        run: () => void toggleColorConvention()
      },
      {
        id: 'nl-quick-entry',
        kind: 'command',
        group: t('commands.display'),
        label: t('v14:ai.nlOpenBtn'),
        keywords: 'natural language quick entry ai trade buy sell',
        icon: Sparkles,
        run: () => openModal('nl_quick_entry')
      },
      {
        id: 'switch-profile',
        kind: 'command',
        group: t('commands.security'),
        label: activeProfile === 'demo' ? t('commands.real') : t('commands.demo'),
        keywords: t('commands.realKeywords'),
        icon: ArrowLeftRight,
        run: () => void switchProfile(activeProfile === 'demo' ? 'real' : 'demo')
      }
    ]

    if (security.isLockEnabled) {
      items.push({
        id: 'sec-lock',
        kind: 'command',
        group: t('commands.security'),
        label: t('commands.lock'),
        keywords: t('commands.lockKeywords'),
        shortcut: formatShortcutLabel('L'),
        icon: Lock,
        run: () => void lockApp()
      })
    }

    return items
  }, [
    t,
    activeProfile,
    aiDrawerOpen,
    lockApp,
    openDataDoctor,
    openMarketIntelTab,
    openModal,
    refreshQuotesNow,
    resolvedTheme,
    security.isLockEnabled,
    security.privacyBlur,
    setActiveView,
    setDisplayCurrency,
    setThemeMode,
    setViewScope,
    switchProfile,
    toggleAiDrawer,
    toggleColorConvention,
    togglePrivacyBlur
  ])

  const instrumentCommands = useMemo<CommandEntry[]>(() => {
    const entries: CommandEntry[] = []
    const seenKeys = new Set<string>()

    for (const asset of assets) {
      if (asset.archived) continue
      const sym = asset.symbol.trim().toUpperCase()
      if (!sym) continue
      const key = `${asset.market}:${sym}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)

      const displayName = ledgerText(asset.name)
      const aliases = displayName !== asset.name ? [asset.name] : []

      entries.push({
        id: `inst-asset-${asset.id}`,
        kind: 'instrument',
        group: t('commands.instruments'),
        label: displayName,
        symbol: sym,
        marketBadge: marketLabels[asset.market],
        keywords: `${sym} ${displayName} ${asset.name}`,
        icon: FileSearch,
        searchCandidate: {
          symbol: sym,
          name: displayName,
          market: asset.market,
          aliases
        },
        run: () =>
          void openInstrumentDossier({
            assetId: asset.id,
            symbol: sym,
            market: asset.market,
            currency: asset.currency
          })
      })
    }

    for (const wl of watchlistItems) {
      const sym = wl.symbol.trim().toUpperCase()
      if (!sym) continue
      const key = `${wl.market}:${sym}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)

      const displayName = ledgerText(wl.name)
      const aliases = displayName !== wl.name ? [wl.name] : []

      entries.push({
        id: `inst-watch-${wl.id}`,
        kind: 'instrument',
        group: t('commands.instruments'),
        label: displayName,
        symbol: sym,
        marketBadge: marketLabels[wl.market],
        keywords: `${sym} ${displayName} ${wl.name}`,
        icon: FileSearch,
        searchCandidate: {
          symbol: sym,
          name: displayName,
          market: wl.market,
          aliases
        },
        run: () =>
          void openInstrumentDossier({
            assetId: null,
            symbol: sym,
            market: wl.market,
            currency: wl.currency
          })
      })
    }

    for (const bm of benchmarkPulse) {
      const sym = (bm.symbol ?? bm.code).trim().toUpperCase()
      if (!sym) continue
      const displayName = systemText(bm.name)
      const aliases = [bm.code]
      if (displayName !== bm.name) aliases.push(bm.name)

      entries.push({
        id: `idx-${bm.id}`,
        kind: 'index',
        group: t('commands.indices'),
        label: displayName,
        symbol: sym,
        marketBadge: bm.market ? marketLabels[bm.market] : bm.currency,
        keywords: `${sym} ${bm.code} ${displayName} ${bm.name}`,
        icon: TrendingUp,
        searchCandidate: {
          symbol: sym,
          name: displayName,
          market: bm.market,
          aliases
        },
        run: () =>
          void openInstrumentDossier({
            assetId: null,
            symbol: sym,
            market: bm.market,
            currency: bm.currency
          })
      })
    }

    return entries
  }, [assets, benchmarkPulse, ledgerText, marketLabels, openInstrumentDossier, systemText, t, watchlistItems])

  const filtered = useMemo<CommandEntry[]>(() => {
    const q = query.trim()
    if (!q) {
      return [...staticCommands, ...instrumentCommands]
    }
    const qLower = q.toLowerCase()
    const scored: Array<{ entry: CommandEntry; score: number; order: number }> = []

    staticCommands.forEach((entry, order) => {
      const score = scoreStaticCommand(entry, qLower)
      if (score > 0) scored.push({ entry, score, order })
    })

    instrumentCommands.forEach((entry, idx) => {
      let score = entry.searchCandidate
        ? scoreInstrumentMatch(q, entry.searchCandidate)
        : 0
      if (score === 0) {
        const candidates = [
          entry.symbol ?? '',
          entry.label,
          entry.keywords,
          ...(entry.searchCandidate?.aliases ?? [])
        ]
        if (candidates.some((field) => field && matchesPinyinQuery(field, q))) {
          const qCompact = qLower.replace(/[\s^._/-]+/g, '')
          const exactPinyin =
            toPinyinInitials(entry.label) === qCompact ||
            toPinyinFull(entry.label) === qCompact
          score = exactPinyin ? 610 : 470
        }
      }
      if (score > 0) {
        scored.push({ entry, score, order: staticCommands.length + idx })
      }
    })

    scored.sort((a, b) => b.score - a.score || a.order - b.order)
    return scored.map((item) => item.entry)
  }, [instrumentCommands, query, staticCommands])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query])

  if (!open) return null

  const executeItem = (entry: CommandEntry | undefined) => {
    if (!entry) return
    closeModal()
    entry.run()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4"
      style={{ backgroundColor: 'rgba(11, 14, 20, 0.52)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeModal()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('commands.title')}
        className="flex w-full max-w-[600px] flex-col overflow-hidden rounded-[10px] border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-modal)'
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            closeModal()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setSelectedIndex((i) => (filtered.length === 0 ? 0 : (i + 1) % filtered.length))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setSelectedIndex((i) =>
              filtered.length === 0 ? 0 : (i - 1 + filtered.length) % filtered.length
            )
          } else if (e.key === 'Enter') {
            e.preventDefault()
            executeItem(filtered[selectedIndex])
          }
        }}
      >
        <div
          className="fv-cmd-search-row flex items-center gap-2.5 border-b px-3.5 py-2.5 transition-shadow"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <Search size={15} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
          <input
            ref={inputRef}
            type="text"
            aria-label={t('commands.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('commands.searchPromptV10')}
            className="h-7 w-full border-0 bg-transparent text-[13.5px] focus:outline-none"
            style={{ color: 'var(--ink-primary)' }}
          />
          <span className="fv-kbd">Esc</span>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('commands.empty', { query })}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon
              const isSelected = idx === selectedIndex
              const isDossierEntry = item.kind === 'instrument' || item.kind === 'index'
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => executeItem(item)}
                  className="flex w-full items-center justify-between gap-3 rounded-[6px] px-2.5 py-2 text-left transition-colors"
                  style={{
                    backgroundColor: isSelected ? 'var(--bg-active)' : 'transparent',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      size={14}
                      strokeWidth={1.75}
                      className="shrink-0"
                      style={{ color: isSelected ? 'var(--accent)' : 'var(--ink-muted)' }}
                    />
                    {item.symbol ? (
                      <span
                        className="shrink-0 font-mono text-[12px] font-medium tabular-nums"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {item.symbol}
                      </span>
                    ) : null}
                    <span className="truncate text-[13px]">{item.label}</span>
                    {item.marketBadge ? <Badge tone="neutral">{item.marketBadge}</Badge> : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {isDossierEntry ? (
                      <Badge tone="accent">{t('commands.openDossier')}</Badge>
                    ) : (
                      <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {item.group}
                      </span>
                    )}
                    {item.shortcut ? <span className="fv-kbd">{item.shortcut}</span> : null}
                  </div>
                </button>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
