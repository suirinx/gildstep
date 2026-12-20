import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Cloud,
  Database,
  RefreshCw,
  Sparkles,
  Wifi,
  WifiOff
} from 'lucide-react'
import {
  ALL_GROUP_SCOPE_KEY,
  DISPLAY_CURRENCIES,
  type BenchmarkPulseItem,
  type DisplayCurrencyCode
} from '@shared/types/domain'
import { formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useLedgerText, useSystemText } from '@renderer/i18n'
import { useAppStore } from '../../stores/useAppStore'

const PULSE_CODE_TO_CANONICAL_SYMBOL: Readonly<Record<string, string>> = {
  CSI300: '000300.SS',
  SP500: '^GSPC',
  NDX100: '^NDX',
  DJI: '^DJI',
  HSI: '^HSI',
  HSTECH: '^HSTECH',
  N225: '^N225'
}

const TICKER_INDEX_ORDER = [
  'CSI300',
  'HSI',
  'SP500',
  'NDX100',
  'SSE',
  'GOLD_INTL',
  'N225',
  'HSTECH'
] as const

const SIMPLE_PRIMARY_INDEX_ORDER = ['CSI300', 'SP500'] as const

function pickWorkspaceIndices(
  items: readonly BenchmarkPulseItem[],
  simpleMode: boolean
): BenchmarkPulseItem[] {
  if (items.length === 0) return []
  const rankMap = new Map<string, number>(TICKER_INDEX_ORDER.map((code, idx) => [code, idx]))
  const matched = items.filter((item) => rankMap.has(item.code.toUpperCase()))
  const source = matched.length > 0 ? matched : [...items]
  const sorted = [...source].sort((a, b) => {
    const aRank = rankMap.get(a.code.toUpperCase()) ?? 99
    const bRank = rankMap.get(b.code.toUpperCase()) ?? 99
    if (aRank !== bRank) return aRank - bRank
    return a.code.localeCompare(b.code)
  })
  if (!simpleMode) {
    return sorted.slice(0, 6)
  }
  const picked: BenchmarkPulseItem[] = []
  const seen = new Set<string>()
  for (const code of SIMPLE_PRIMARY_INDEX_ORDER) {
    const found = sorted.find((item) => item.code.trim().toUpperCase() === code)
    if (found) {
      picked.push(found)
      seen.add(found.code.trim().toUpperCase())
    }
  }
  for (const item of sorted) {
    if (picked.length >= 2) break
    const norm = item.code.trim().toUpperCase()
    if (!seen.has(norm)) {
      picked.push(item)
      seen.add(norm)
    }
  }
  return picked
}

function formatTickerPct(locale: AppLocale, changeBps: number | null): string {
  if (changeBps === null || !Number.isFinite(changeBps)) return '--'
  const absText = formatPercent(locale, Math.abs(changeBps) / 10_000, 2)
  if (changeBps > 0) return `+${absText}`
  if (changeBps < 0) return `-${absText}`
  return absText
}

function isGlobalMarketsWeekendClosed(now = new Date()): boolean {
  const dayUtc = now.getUTCDay()
  const hourUtc = now.getUTCHours()
  // Saturday (UTC) after US Friday close or Sunday before Asia Monday open
  if (dayUtc === 6 && hourUtc >= 1) return true
  if (dayUtc === 0 && hourUtc < 23) return true
  return false
}

function formatProviderBadgeShort(provider: string | null | undefined): string {
  if (!provider) return ''
  if (provider === 'agy') return 'AGY'
  if (provider === 'manual_paste') return 'Manual'
  return 'CLI'
}

export function WorkspaceContextHeader() {
  const { t, i18n } = useTranslation('shell')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()

  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const isSimpleMode = uiExperienceMode !== 'pro'
  const syncMirrorStatus = useAppStore((s) => s.syncMirrorStatus)
  const openSettingsSection = useAppStore((s) => s.openSettingsSection)
  const viewScope = useAppStore((s) => s.viewScope)
  const setViewScope = useAppStore((s) => s.setViewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const setGroupScopeKey = useAppStore((s) => s.setGroupScopeKey)
  const groups = useAppStore((s) => s.groups)
  const displayCurrency = useAppStore((s) => s.displayCurrency)
  const setDisplayCurrency = useAppStore((s) => s.setDisplayCurrency)
  const refreshingQuotes = useAppStore((s) => s.refreshingQuotes)
  const refreshQuotesNow = useAppStore((s) => s.refreshQuotesNow)
  const lastQuoteRefresh = useAppStore((s) => s.lastQuoteRefresh)
  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)
  const loadingBenchmarkPulse = useAppStore((s) => s.loadingBenchmarkPulse)
  const loadBenchmarkPulse = useAppStore((s) => s.loadBenchmarkPulse)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const setFocusGlobalIndexCode = useAppStore((s) => s.setFocusGlobalIndexCode)
  const aiDrawerOpen = useAppStore((s) => s.aiDrawerOpen)
  const toggleAiDrawer = useAppStore((s) => s.toggleAiDrawer)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const detectedAgentProviders = useAppStore((s) => s.detectedAgentProviders)
  const accounts = useAppStore((s) => s.accounts)
  const positions = useAppStore((s) => s.positions)
  const security = useAppStore((s) => s.security)
  const liveIndexSnapshots = useAppStore((s) => s.liveIndexSnapshots)
  const setLiveIndexSnapshots = useAppStore((s) => s.setLiveIndexSnapshots)

  const loadLiveIndexSnapshots = useMemo(
    () => async () => {
      const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
      if (!r5?.fetchCategorizedIndices) return
      try {
        const res = await r5.fetchCategorizedIndices()
        if (res && res.ok && res.data?.snapshotsBySymbol) {
          setLiveIndexSnapshots(res.data.snapshotsBySymbol)
        }
      } catch {
        // Honest fallback: keep existing state
      }
    },
    [setLiveIndexSnapshots]
  )

  const pulseLoadedRef = useRef(false)
  const liveIdxLoadedRef = useRef(false)
  useEffect(() => {
    if (benchmarkPulse.length === 0 && !loadingBenchmarkPulse && !pulseLoadedRef.current) {
      pulseLoadedRef.current = true
      void loadBenchmarkPulse()
    }
  }, [benchmarkPulse.length, loadingBenchmarkPulse, loadBenchmarkPulse])

  useEffect(() => {
    if (security.isLocked || security.lockConfigState === 'lock_config_corrupted') return
    if (accounts.length === 0 && positions.length === 0) return
    if (!liveIdxLoadedRef.current) {
      liveIdxLoadedRef.current = true
      void loadLiveIndexSnapshots()
    }
  }, [accounts.length, loadLiveIndexSnapshots, positions.length, security.isLocked, security.lockConfigState])

  const enrichedBenchmarkPulse = useMemo<BenchmarkPulseItem[]>(() => {
    const base = benchmarkPulse.map((item) => {
      const canonicalSym =
        PULSE_CODE_TO_CANONICAL_SYMBOL[item.code.trim().toUpperCase()] ??
        item.symbol?.trim().toUpperCase()
      const live = canonicalSym ? liveIndexSnapshots[canonicalSym] : undefined
      if (live && live.changeBps !== null) {
        return {
          ...item,
          changeBps: live.changeBps,
          latestDate: live.observedAt ? live.observedAt.slice(0, 10) : item.latestDate
        }
      }
      return item
    })
    if (base.length > 0) return base

    const fallbackSpecs = [
      { code: 'CSI300', symbol: '000300.SS', name: t('v1:r6.indices.csi300') },
      { code: 'SP500', symbol: '^GSPC', name: t('v1:r6.indices.sp500') }
    ]
    const synthesized: BenchmarkPulseItem[] = []
    for (const spec of fallbackSpecs) {
      const live = liveIndexSnapshots[spec.symbol]
      if (!live) continue
      synthesized.push({
        id: `live-${spec.code}`,
        code: spec.code,
        name: spec.name,
        symbol: spec.symbol,
        market: spec.symbol === '000300.SS' ? 'CN_A' : 'US',
        currency: spec.symbol === '000300.SS' ? 'CNY' : 'USD',
        priceUnit: 'share',
        latestDate: live.observedAt ? live.observedAt.slice(0, 10) : null,
        latestValueScaled: null,
        prevDate: null,
        prevValueScaled: null,
        changeBps: live.changeBps,
        source: live.source,
        isStale: live.dataQuality === 'CACHED' || live.dataQuality === 'DELAYED',
        pointCount: live.price !== null ? 1 : 0
      })
    }
    return synthesized
  }, [benchmarkPulse, liveIndexSnapshots, t])

  const tickerIndices = useMemo(
    () => pickWorkspaceIndices(enrichedBenchmarkPulse, isSimpleMode),
    [enrichedBenchmarkPulse, isSimpleMode]
  )
  const hiddenTickerCount = isSimpleMode
    ? Math.max(0, enrichedBenchmarkPulse.length - tickerIndices.length)
    : 0
  const visibleGroups =
    viewScope === 'investment' ? groups.filter((g) => g.scope === 'investment') : groups

  const quoteTimeShort = useMemo(() => {
    if (!lastQuoteRefresh?.refreshedAt) return null
    try {
      return new Date(lastQuoteRefresh.refreshedAt).toLocaleTimeString(i18n.language, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      })
    } catch {
      return null
    }
  }, [i18n.language, lastQuoteRefresh?.refreshedAt])

  const quoteStatusText = lastQuoteRefresh?.offlineMode
    ? t('v1:titlebar.quoteOfflineCache')
    : quoteTimeShort
      ? t('v1:titlebar.quoteUpdated', { time: quoteTimeShort })
      : isGlobalMarketsWeekendClosed()
        ? t('v1:titlebar.quoteMarketClosed')
        : t('v1:titlebar.quotePending')

  const storageLabel = syncMirrorStatus?.settings.enabled
    ? syncMirrorStatus.remoteStatus === 'conflict'
      ? t('v1:workspaceHeader.storageConflict')
      : t('v1:workspaceHeader.storageSynced')
    : t('v1:workspaceHeader.storageLocal')

  const configuredProviderShort = formatProviderBadgeShort(agentConfig?.preferredProvider)
  const activeProviderReady = useMemo(() => {
    const provider = agentConfig?.preferredProvider
    if (!provider) return false
    if (provider === 'custom_cli') return Boolean(agentConfig?.customCliConfigured)
    if (provider === 'manual_paste') return true
    return detectedAgentProviders.some((p) => p.provider === provider && p.available)
  }, [agentConfig, detectedAgentProviders])

  return (
    <div
      role="region"
      aria-label={t('v1:workspaceHeader.ariaLabel')}
      data-testid="workspace-context-header"
      className="flex w-full max-w-full shrink-0 flex-wrap items-center justify-between gap-2 overflow-x-clip border-b px-3 py-2 lg:px-6"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-hairline)'
      }}
    >
      {/* Left: Honest Storage Badge + Live Quote Sync Status + Major Indices Strip */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="titlebar-sync-badge"
          onClick={() => openSettingsSection('sync')}
          title={t('v1:titlebar.syncTitle')}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)'
          }}
        >
          {syncMirrorStatus?.settings.enabled ? (
            <Cloud
              size={12}
              strokeWidth={1.85}
              style={{
                color:
                  syncMirrorStatus.remoteStatus === 'conflict'
                    ? 'var(--status-warn)'
                    : 'var(--status-ok)'
              }}
            />
          ) : (
            <Database size={12} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          )}
          <span className="whitespace-nowrap">{storageLabel}</span>
        </button>

        <div
          data-testid="workspace-quote-status"
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)'
          }}
        >
          {lastQuoteRefresh?.offlineMode ? (
            <WifiOff size={12} strokeWidth={1.8} style={{ color: 'var(--status-warn)' }} />
          ) : (
            <Wifi size={12} strokeWidth={1.8} style={{ color: 'var(--status-ok)' }} />
          )}
          <span className="font-mono-num whitespace-nowrap">{quoteStatusText}</span>
          <button
            type="button"
            data-testid="workspace-refresh-quotes-btn"
            onClick={() => {
              void refreshQuotesNow()
              void loadLiveIndexSnapshots()
            }}
            disabled={refreshingQuotes}
            aria-label={t('v1:workspaceHeader.refreshQuotes')}
            title={t('v1:workspaceHeader.refreshQuotes')}
            className="ml-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            style={{ color: 'var(--ink-muted)' }}
          >
            <RefreshCw
              size={11.5}
              strokeWidth={1.85}
              className={refreshingQuotes ? 'fv-spin' : ''}
            />
          </button>
        </div>

        {tickerIndices.length > 0 ? (
          <div
            aria-label={t('ticker.label', { defaultValue: 'Global Market Indices' })}
            className="hidden min-w-0 items-center gap-1 overflow-hidden border-l pl-2.5 xl:flex"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {tickerIndices.map((idx, position) => {
              const change = idx.changeBps
              const toneColor =
                change === null || change === 0
                  ? 'var(--ink-muted)'
                  : change > 0
                    ? 'var(--pnl-up)'
                    : 'var(--pnl-down)'
              const label = systemText(idx.name)
              const responsiveChipVisibility = isSimpleMode
                ? 'inline-flex'
                : position < 2
                  ? 'inline-flex'
                  : position < 4
                    ? 'hidden xl:inline-flex'
                    : 'hidden 2xl:inline-flex'
              const normalizedCode = idx.code.trim().toUpperCase()

              return (
                <button
                  key={idx.id}
                  type="button"
                  data-testid={`titlebar-index-chip-${normalizedCode}`}
                  onClick={() => {
                    setFocusGlobalIndexCode?.(normalizedCode)
                    navigateToViewTab('holdings', 'market_kline')
                  }}
                  className={`${responsiveChipVisibility} shrink-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11.5px] transition-colors hover:bg-[var(--bg-hover)]`}
                  title={t('ticker.openTrend', {
                    name: label,
                    defaultValue: `${label} — View global index trends`
                  })}
                >
                  <span
                    className="max-w-[82px] truncate font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {label}
                  </span>
                  <span
                    className="font-mono-num text-[11.5px] font-medium"
                    style={{ color: toneColor }}
                  >
                    {formatTickerPct(locale, change)}
                  </span>
                </button>
              )
            })}
            {hiddenTickerCount > 0 ? (
              <button
                type="button"
                data-testid="titlebar-index-more-btn"
                onClick={() => navigateToViewTab('holdings', 'market_kline')}
                aria-label={t('ticker.moreIndices', {
                  count: benchmarkPulse.length,
                  defaultValue: 'View all {{count}} global index trends'
                })}
                title={t('ticker.moreIndices', {
                  count: benchmarkPulse.length,
                  defaultValue: 'View all {{count}} global index trends'
                })}
                className="inline-flex h-5 shrink-0 items-center rounded-full border px-1.5 font-mono text-[10.5px] font-medium tabular-nums transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
              >
                +{hiddenTickerCount}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Right: Scope + Group Filter + Display Currency (+ Local AI button in Pro Mode) */}
      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
        <div
          className="flex h-8 items-center rounded-full border px-1"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div
            role="radiogroup"
            aria-label={t('scope.label')}
            data-testid="workspace-scope-select"
            data-scope-control="segmented-pill"
            className="grid grid-cols-2 items-center gap-0.5 rounded-full p-0.5"
          >
            {(['investment', 'net_worth'] as const).map((scope) => {
              const active = viewScope === scope
              const label =
                scope === 'investment'
                  ? t('v1:r7.shell.scopeInvestment', { defaultValue: t('scope.investment') })
                  : t('v1:r7.shell.scopeNetWorth', { defaultValue: t('scope.netWorth') })
              return (
                <button
                  key={scope}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`workspace-scope-${scope}`}
                  data-active={active ? 'true' : 'false'}
                  onClick={() => setViewScope(scope)}
                  className="h-6 rounded-full px-2.5 text-center text-[11.5px] font-medium whitespace-nowrap transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                    color: active ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    boxShadow: active ? '0 1px 2px rgba(0, 0, 0, 0.14)' : 'none'
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>

          {visibleGroups.length > 0 ? (
            <>
              <span
                aria-hidden="true"
                className="mx-0.5 hidden h-3.5 w-px lg:inline-block"
                style={{ backgroundColor: 'var(--border-strong)' }}
              />
              <select
                aria-label={t('scope.filter')}
                data-testid="workspace-group-select"
                value={groupScopeKey}
                onChange={(e) => setGroupScopeKey(e.target.value)}
                className="hidden h-6 max-w-[132px] border-0 bg-transparent px-1.5 text-[12px] focus:outline-none lg:inline-block"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <option value={ALL_GROUP_SCOPE_KEY}>
                  {viewScope === 'investment' ? t('scope.groups') : t('scope.personal')}
                </option>
                {visibleGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {ledgerText(g.name)}
                  </option>
                ))}
              </select>
            </>
          ) : null}

          <span
            aria-hidden="true"
            className="mx-0.5 h-3.5 w-px"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />

          <select
            aria-label={t('scope.currency')}
            data-testid="workspace-currency-select"
            value={displayCurrency}
            onChange={(e) => void setDisplayCurrency(e.target.value as DisplayCurrencyCode)}
            className="h-6 border-0 bg-transparent pr-1.5 pl-1 font-mono text-[12px] font-medium tabular-nums focus:outline-none"
            style={{ color: 'var(--ink-secondary)' }}
            title={t('scope.fx', { code: displayCurrency })}
          >
            {DISPLAY_CURRENCIES.map((code: DisplayCurrencyCode) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>

        {!isSimpleMode ? (
          <button
            type="button"
            data-testid="titlebar-ai-drawer-btn"
            data-active={aiDrawerOpen}
            aria-pressed={aiDrawerOpen}
            onClick={toggleAiDrawer}
            title={t('aiDrawer.toggleHint', { defaultValue: 'Local AI Copilot (Ctrl+I)' })}
            className="flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: aiDrawerOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: aiDrawerOpen ? 'var(--accent)' : 'var(--accent-border)',
              color: aiDrawerOpen ? 'var(--accent)' : 'var(--ink-primary)'
            }}
          >
            <Sparkles size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            {configuredProviderShort ? (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: activeProviderReady ? 'var(--status-ok)' : 'var(--accent)'
                }}
              />
            ) : null}
            <span>{t('aiDrawer.toggleLabel', { defaultValue: 'Local AI' })}</span>
            {configuredProviderShort ? (
              <span
                data-testid="titlebar-ai-provider-badge"
                className="hidden font-mono text-[10.5px] xl:inline"
                style={{ color: 'var(--ink-secondary)' }}
              >
                · {configuredProviderShort}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
    </div>
  )
}
