import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLedgerText, useSystemText } from '@renderer/i18n'
import {
  ChevronDown,
  ClipboardCheck,
  Cloud,
  CloudOff,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import {
  ALL_GROUP_SCOPE_KEY,
  DISPLAY_CURRENCIES,
  type BenchmarkPulseItem,
  type DisplayCurrencyCode,
  type ViewScope
} from '@shared/types/domain'
import { formatPercent, type AppLocale } from '@shared/i18n'
import { useAppStore } from '../../stores/useAppStore'

export interface TitleBarProps {
  /** Minimal mode used on LockScreen & RecoveryScreen (only brand + window controls) */
  minimal?: boolean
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

function pickTickerIndices(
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

function formatProviderBadgeShort(provider: string | null | undefined): string {
  switch (provider) {
    case 'agy':
      return 'AGY'
    case 'codex':
      return 'Codex'
    case 'claude':
      return 'Claude'
    case 'custom_cli':
      return 'CLI'
    case 'manual_paste':
      return 'Manual'
    default:
      return ''
  }
}

function formatTickerPct(locale: AppLocale, changeBps: number | null): string {
  if (changeBps === null || !Number.isFinite(changeBps)) return '--'
  const absText = formatPercent(locale, Math.abs(changeBps) / 10_000, 2)
  if (changeBps > 0) return `+${absText}`
  if (changeBps < 0) return `-${absText}`
  return absText
}

function BrandEmblem() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* K2 Matte Pine-Charcoal Squircle */}
      <rect
        x="1.25"
        y="1.25"
        width="29.5"
        height="29.5"
        rx="7.5"
        fill="#14191B"
        stroke="#D6B872"
        strokeOpacity="0.45"
        strokeWidth="1"
      />
      {/* Symmetric Satin Champagne Open Vault Ring */}
      <path
        d="M9.2 6.8A11.2 11.2 0 0 0 9.2 25.2M22.8 6.8A11.2 11.2 0 0 1 22.8 25.2"
        stroke="#D6B872"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Three Stepped Rounded Asset Bars (Sage -> Warm Ivory -> Warm Brass) */}
      <rect x="9.5" y="17.8" width="3.3" height="6.2" rx="1.4" fill="#75B89A" />
      <rect x="14.35" y="14.2" width="3.3" height="9.8" rx="1.4" fill="#F0EBDD" />
      <rect x="19.2" y="11.0" width="3.3" height="13.0" rx="1.4" fill="#D6B872" />
      {/* 4-Pointed Emerald-Gold Star Spark above Highest Bar */}
      <path
        d="M20.85 6.4L21.45 8.15L23.2 8.75L21.45 9.35L20.85 11.1L20.25 9.35L18.5 8.75L20.25 8.15Z"
        fill="#75B89A"
      />
    </svg>
  )
}

export function TitleBar({ minimal = false }: TitleBarProps) {
  const { t } = useTranslation('shell')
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
  const security = useAppStore((s) => s.security)
  const togglePrivacyBlur = useAppStore((s) => s.togglePrivacyBlur)
  const aiDrawerOpen = useAppStore((s) => s.aiDrawerOpen)
  const toggleAiDrawer = useAppStore((s) => s.toggleAiDrawer)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const detectedAgentProviders = useAppStore((s) => s.detectedAgentProviders)
  const refreshingQuotes = useAppStore((s) => s.refreshingQuotes)
  const refreshQuotesNow = useAppStore((s) => s.refreshQuotesNow)
  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)
  const loadingBenchmarkPulse = useAppStore((s) => s.loadingBenchmarkPulse)
  const loadBenchmarkPulse = useAppStore((s) => s.loadBenchmarkPulse)
  const openMarketIntelTab = useAppStore((s) => s.openMarketIntelTab)
  const setFocusGlobalIndexCode = useAppStore((s) => s.setFocusGlobalIndexCode)
  const lockApp = useAppStore((s) => s.lockApp)
  const openModal = useAppStore((s) => s.openModal)
  const isWindowMaximized = useAppStore((s) => s.isWindowMaximized)
  const setIsWindowMaximized = useAppStore((s) => s.setIsWindowMaximized)

  const [quickMenuOpen, setQuickMenuOpen] = useState(false)
  const quickMenuRef = useRef<HTMLDivElement | null>(null)
  const pulseLoadedRef = useRef(false)

  useEffect(() => {
    if (minimal) return
    if (benchmarkPulse.length === 0 && !loadingBenchmarkPulse && !pulseLoadedRef.current) {
      pulseLoadedRef.current = true
      void loadBenchmarkPulse()
    }
  }, [minimal, benchmarkPulse.length, loadingBenchmarkPulse, loadBenchmarkPulse])

  useEffect(() => {
    if (!quickMenuOpen) return
    const handlePointerDown = (e: MouseEvent) => {
      if (quickMenuRef.current && !quickMenuRef.current.contains(e.target as Node)) {
        setQuickMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickMenuOpen(false)
    }
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [quickMenuOpen])

  const tickerIndices = useMemo(
    () => pickTickerIndices(benchmarkPulse, isSimpleMode),
    [benchmarkPulse, isSimpleMode]
  )
  const hiddenTickerCount = isSimpleMode
    ? Math.max(0, benchmarkPulse.length - tickerIndices.length)
    : 0
  const visibleGroups =
    viewScope === 'investment' ? groups.filter((g) => g.scope === 'investment') : groups

  const configuredProviderShort = formatProviderBadgeShort(agentConfig?.preferredProvider)
  const activeProviderReady = useMemo(() => {
    const provider = agentConfig?.preferredProvider
    if (!provider) return false
    if (provider === 'custom_cli') return Boolean(agentConfig?.customCliConfigured)
    if (provider === 'manual_paste') return true
    return detectedAgentProviders.some((p) => p.provider === provider && p.available)
  }, [agentConfig, detectedAgentProviders])

  const brandTitle = locale === 'zh-CN' ? `${t('brand')} · Gildstep` : t('brand')

  const handleMinimize = () => {
    void window.folioApi?.minimizeWindow?.()
  }

  const handleToggleMaximize = async () => {
    const res = await window.folioApi?.toggleMaximizeWindow?.()
    if (res && res.ok) {
      setIsWindowMaximized(res.data.maximized)
    }
  }

  const handleClose = () => {
    void window.folioApi?.closeWindow?.()
  }

  return (
    <header
      className="app-drag flex shrink-0 items-center justify-between gap-2 border-b pl-3 select-none"
      style={{
        height: 'var(--titlebar-height, 44px)',
        backgroundColor: 'var(--bg-chrome)',
        borderColor: 'var(--border-hairline)'
      }}
    >
      {/* Left: Brand + Compact Single-Line Global Market Indices Ticker + Discreet Demo Pill */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
        <div className="flex shrink-0 items-center gap-2">
          <BrandEmblem />
          <span
            className="text-[12.5px] font-semibold tracking-[-0.015em] whitespace-nowrap"
            style={{ color: 'var(--ink-primary)' }}
          >
            {brandTitle}
          </span>
        </div>

        {!minimal && tickerIndices.length > 0 ? (
          <div
            aria-label={t('ticker.label', { defaultValue: 'Global Market Indices' })}
            className="app-no-drag hidden min-w-0 items-center gap-1 overflow-hidden border-l pl-2.5 lg:flex"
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
                    ? 'hidden min-[1360px]:inline-flex'
                    : 'hidden min-[1760px]:inline-flex'

              const normalizedCode = idx.code.trim().toUpperCase()

              return (
                <button
                  key={idx.id}
                  type="button"
                  data-testid={`titlebar-index-chip-${normalizedCode}`}
                  onClick={() => {
                    setFocusGlobalIndexCode?.(normalizedCode)
                    openMarketIntelTab('breadth')
                  }}
                  className={`${responsiveChipVisibility} shrink-0 items-center gap-1.5 rounded-[5px] px-1.5 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-hover)]`}
                  title={t('ticker.openTrend', {
                    name: label,
                    defaultValue: `${label} — View global index trends`
                  })}
                >
                  <span
                    className="max-w-[74px] truncate font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {label}
                  </span>
                  <span
                    className="font-mono-num text-[11px] font-medium"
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
                onClick={() => openMarketIntelTab('breadth')}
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

        {!minimal ? (
          <button
            type="button"
            data-testid="titlebar-sync-badge"
            onClick={() => openSettingsSection('sync')}
            title={
              locale === 'zh-CN'
                ? '查看多端同步状态与设备管理'
                : 'View multi-device sync status & paired devices'
            }
            className="app-no-drag hidden h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] sm:inline-flex"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            {syncMirrorStatus?.settings.enabled ? (
              <Cloud size={11.5} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
            ) : (
              <CloudOff size={11.5} strokeWidth={1.85} style={{ color: 'var(--ink-muted)' }} />
            )}
            <span className="whitespace-nowrap">
              {syncMirrorStatus?.settings.enabled
                ? syncMirrorStatus.remoteStatus === 'conflict'
                  ? locale === 'zh-CN'
                    ? '需核对冲突'
                    : 'Review Conflicts'
                  : locale === 'zh-CN'
                    ? '已连接同步'
                    : 'Synced'
                : locale === 'zh-CN'
                  ? '仅本机离线'
                  : 'Local Offline'}
            </span>
          </button>
        ) : null}
      </div>

      {/* Right: Scope/Currency Pill + Ctrl+K + Privacy + Local AI Toggle + Primary +Record CTA + Caption */}
      <div className="app-no-drag flex h-full shrink-0 items-center">
        {!minimal ? (
          <div className="flex items-center gap-1.5 pr-2">
            {/* Compact Low-Noise Scope + Group + Currency Selector Pill */}
            <div
              className="flex h-7 items-center rounded-full border px-1"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <select
                aria-label={t('scope.label')}
                value={viewScope}
                onChange={(e) => setViewScope(e.target.value as ViewScope)}
                className="h-6 w-auto min-w-[116px] max-w-[152px] border-0 bg-transparent pr-2 pl-2 text-[11.5px] font-medium focus:outline-none xl:min-w-[136px] xl:max-w-[172px] xl:pr-2.5"
                style={{ color: 'var(--ink-primary)' }}
              >
                <option value="net_worth">{t('scope.netWorth')}</option>
                <option value="investment">{t('scope.investment')}</option>
              </select>

              {visibleGroups.length > 0 ? (
                <>
                  <span
                    aria-hidden="true"
                    className="mx-0.5 hidden h-3.5 w-px 2xl:inline-block"
                    style={{ backgroundColor: 'var(--border-strong)' }}
                  />
                  <select
                    aria-label={t('scope.filter')}
                    value={groupScopeKey}
                    onChange={(e) => setGroupScopeKey(e.target.value)}
                    className="hidden h-6 max-w-[116px] border-0 bg-transparent px-1 text-[11.5px] focus:outline-none 2xl:inline-block"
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
                value={displayCurrency}
                onChange={(e) => void setDisplayCurrency(e.target.value as DisplayCurrencyCode)}
                className="h-6 border-0 bg-transparent pr-1.5 pl-1 font-mono text-[11.5px] font-medium tabular-nums focus:outline-none"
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

            {/* Ctrl+K Search Pill */}
            <button
              type="button"
              onClick={() => openModal('command_palette')}
              className="flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-muted)'
              }}
              aria-label={t('commands.open')}
              title={t('commands.hint')}
            >
              <Search size={12.5} strokeWidth={1.75} />
              <span className="font-mono text-[10.5px]">Ctrl+K</span>
            </button>

            {/* Refresh Quotes Icon */}
            <button
              type="button"
              onClick={() => void refreshQuotesNow()}
              disabled={refreshingQuotes}
              className="fv-icon-btn"
              aria-label={t('quotes.refresh')}
              title={t('quotes.hint')}
            >
              <RefreshCw
                size={13.5}
                strokeWidth={1.75}
                className={refreshingQuotes ? 'fv-spin' : ''}
              />
            </button>

            {/* Privacy Mask Toggle (expands into an unmistakable soft-brass pill when active) */}
            <button
              type="button"
              data-testid="titlebar-privacy-btn"
              onClick={() => void togglePrivacyBlur()}
              data-active={security.privacyBlur}
              aria-pressed={security.privacyBlur}
              className={
                security.privacyBlur
                  ? 'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-colors'
                  : 'fv-icon-btn'
              }
              style={
                security.privacyBlur
                  ? {
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent)',
                      color: 'var(--accent)'
                    }
                  : undefined
              }
              aria-label={security.privacyBlur ? t('privacy.disable') : t('privacy.enable')}
              title={security.privacyBlur ? t('privacy.active') : t('privacy.hint')}
            >
              {security.privacyBlur ? (
                <>
                  <EyeOff size={13.5} strokeWidth={1.9} />
                  <span data-testid="titlebar-privacy-active-pill">
                    {t('privacy.activePill', { defaultValue: 'Amounts Hidden' })}
                  </span>
                </>
              ) : (
                <Eye size={14} strokeWidth={1.75} />
              )}
            </button>

            {security.isLockEnabled ? (
              <button
                type="button"
                data-testid="titlebar-lock-btn"
                onClick={() => void lockApp()}
                className="fv-icon-btn"
                aria-label={t('lock.now')}
                title={t('lock.shortcut')}
              >
                <Lock size={13.5} strokeWidth={1.75} />
              </button>
            ) : null}

            {/* Collapsed Local AI Copilot Toggle Pill */}
            <button
              type="button"
              data-testid="titlebar-ai-drawer-btn"
              data-active={aiDrawerOpen}
              aria-pressed={aiDrawerOpen}
              onClick={toggleAiDrawer}
              title={t('aiDrawer.toggleHint', { defaultValue: 'Local AI Copilot (Ctrl+I)' })}
              className="flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]"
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

            {/* Crisp White Pill "+ Record" + Quick Actions Popover */}
            <div ref={quickMenuRef} className="relative flex items-center">
              <div className="flex items-center">
                <button
                  type="button"
                  data-testid="titlebar-record-btn"
                  onClick={() => openModal('quick_transaction')}
                  title={t('nav.tradeHint')}
                  aria-label={t('nav.trade')}
                  className="fv-btn fv-btn-primary !h-7 !rounded-l-full !rounded-r-none !border-r-0 !pr-2 !pl-2.5 !text-[11.5px] font-semibold whitespace-nowrap"
                >
                  <Plus size={13} strokeWidth={2.3} />
                  <span>{t('nav.tradeShort', { defaultValue: 'Record' })}</span>
                </button>
                <button
                  type="button"
                  data-testid="titlebar-quick-actions-btn"
                  onClick={() => setQuickMenuOpen((v) => !v)}
                  aria-haspopup="menu"
                  aria-expanded={quickMenuOpen}
                  aria-label={t('nav.quickActions', { defaultValue: 'More entry & review actions' })}
                  title={t('nav.quickActions', { defaultValue: 'More entry & review actions' })}
                  className="fv-btn fv-btn-primary !h-7 !rounded-l-none !rounded-r-full !px-1.5"
                  style={{
                    borderLeft: '1px solid rgba(128, 128, 128, 0.28)'
                  }}
                >
                  <ChevronDown size={12} strokeWidth={2.2} />
                </button>
              </div>

              {quickMenuOpen ? (
                <div
                  role="menu"
                  className="absolute top-full right-0 z-50 mt-1.5 w-52 overflow-hidden rounded-[10px] border p-1"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    boxShadow: 'var(--shadow-popover)'
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('quick_transaction')
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <span className="flex items-center gap-2">
                      <Plus size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                      <span>{t('nav.trade')}</span>
                    </span>
                    <span className="fv-kbd">N</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('calibration')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <SlidersHorizontal size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('nav.adjustShort')}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('quick_checkin')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <ClipboardCheck size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('nav.checkin')}</span>
                  </button>

                  <div
                    className="my-1 border-t"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('repayment')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <CreditCard size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('commands.repay')}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('csv_import')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <FileSpreadsheet size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('settings:csv.import')}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Native Windows Caption Controls */}
        <div
          className="flex h-full items-stretch border-l"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <button
            type="button"
            onClick={handleMinimize}
            className="flex w-11 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label={t('window.minimizeLabel')}
            title={t('window.minimize')}
          >
            <Minus size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => void handleToggleMaximize()}
            className="flex w-11 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label={isWindowMaximized ? t('window.restoreLabel') : t('window.maximizeLabel')}
            title={isWindowMaximized ? t('window.restore') : t('window.maximize')}
          >
            {isWindowMaximized ? (
              <Copy size={12.5} strokeWidth={1.75} />
            ) : (
              <Square size={12.5} strokeWidth={1.75} />
            )}
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="flex w-11 items-center justify-center transition-colors hover:bg-[#dc2626] hover:text-white"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label={t('window.closeLabel')}
            title={t('window.close')}
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </header>
  )
}
