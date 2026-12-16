import { useTranslation } from 'react-i18next'
import {
  ArrowLeftRight,
  Bell,
  Briefcase,
  Compass,
  Flame,
  Globe,
  Grid2x2,
  Landmark,
  LayoutDashboard,
  ListOrdered,
  Monitor,
  Moon,
  Newspaper,
  PanelLeftClose,
  PanelLeftOpen,
  Scale,
  Settings,
  Sun,
  TrendingUp
} from 'lucide-react'
import { useAppStore, type NavViewId } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

interface NavItemDef {
  id: NavViewId
  icon: typeof LayoutDashboard
  labelKey: string
  proOnly?: boolean
}

/**
 * Default 5-item everyday primary navigation (Spec §4.4):
 * overview, holdings, journal (ledger), returns, plan.
 */
export const EVERYDAY_PRIMARY_NAV_ITEMS: readonly NavItemDef[] = [
  { id: 'overview', icon: LayoutDashboard, labelKey: 'v1:nav.overview' },
  { id: 'holdings', icon: Briefcase, labelKey: 'v1:nav.holdings' },
  { id: 'journal', icon: ListOrdered, labelKey: 'v1:nav.journal' },
  { id: 'returns', icon: TrendingUp, labelKey: 'v1:nav.returns' },
  { id: 'plan', icon: Compass, labelKey: 'v1:nav.plan' }
] as const

/**
 * Always-visible Market & Tools section (Round 5 Batch 2):
 * market (Global Market Home), quota (QDII Fund Quotas), tools (More Tools Hub).
 */
export const MARKET_TOOLS_NAV_ITEMS: readonly NavItemDef[] = [
  { id: 'market', icon: Globe, labelKey: 'v1:nav.market' },
  { id: 'quota', icon: Landmark, labelKey: 'v1:nav.quota' },
  { id: 'tools', icon: Grid2x2, labelKey: 'v1:nav.tools' }
] as const

/**
 * Pro Mode collapsible navigation entries (folded by default when Pro Mode is OFF).
 */
export const PRO_MODE_NAV_ITEMS: readonly NavItemDef[] = [
  { id: 'rebalance', icon: Scale, labelKey: 'v1:nav.rebalance', proOnly: true },
  { id: 'intel', icon: Newspaper, labelKey: 'v1:nav.intel', proOnly: true },
  { id: 'alerts', icon: Bell, labelKey: 'v1:nav.alerts', proOnly: true },
  { id: 'short_term', icon: Flame, labelKey: 'v1:nav.short_term', proOnly: true }
] as const

export function Sidebar() {
  const { t } = useTranslation('shell')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const setLocale = useAppStore((s) => s.setLocale)
  const activeView = useAppStore((s) => s.activeView)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const proModeEnabled = uiExperienceMode === 'pro'
  const themeMode = useAppStore((s) => s.themeMode)
  const setThemeMode = useAppStore((s) => s.setThemeMode)
  const colorConvention = useAppStore((s) => s.colorConvention)
  const toggleColorConvention = useAppStore((s) => s.toggleColorConvention)
  const alertEvents = useAppStore((s) => s.alertEvents)
  const statements = useAppStore((s) => s.statements)
  const cashMetrics = useAppStore((s) => s.cashMetrics)
  const autoExecutionState = useAppStore((s) => s.autoExecutionState)

  const unreadAlertsCount = alertEvents.filter((e) => e.status === 'unread').length
  const overdueOrShortfallCount =
    statements.filter((st) => st.status === 'overdue').length +
    (cashMetrics?.accountShortfalls.filter((s) => s.shortfallMinor > 0).length ?? 0)
  const pendingConfirmCount = autoExecutionState?.riskStatus.pendingConfirmCount ?? 0

  const visibleProItems = PRO_MODE_NAV_ITEMS.filter(
    (item) => proModeEnabled || activeView === item.id
  )

  const cycleTheme = () => {
    const next = themeMode === 'dark' ? 'light' : themeMode === 'light' ? 'system' : 'dark'
    void setThemeMode(next)
  }

  const themeTitle =
    themeMode === 'system'
      ? t('theme.system')
      : themeMode === 'light'
        ? t('theme.light')
        : t('theme.dark')

  const monogramText = t('v1:nav.monogram')
  const settingsActive = activeView === 'settings'
  const settingsLabel = t('v1:nav.settings')

  const renderNavButton = (item: NavItemDef) => {
    const Icon = item.icon
    const label = t(item.labelKey)
    const active =
      activeView === item.id || (item.id === 'plan' && activeView === 'obligations')
    const badgeCount =
      item.id === 'alerts'
        ? unreadAlertsCount
        : item.id === 'plan'
          ? overdueOrShortfallCount
          : item.id === 'short_term'
            ? pendingConfirmCount
            : 0

    return (
      <button
        key={item.id}
        type="button"
        data-testid={`nav-${item.id}`}
        data-nav-id={item.id}
        data-pro-nav={item.proOnly ? 'true' : 'false'}
        onClick={() => setActiveView(item.id)}
        aria-current={active ? 'page' : undefined}
        aria-label={label}
        title={label}
        className={`relative flex h-9 w-full items-center rounded-[8px] border transition-colors ${
          sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-2.5'
        } ${active ? '' : 'hover:bg-[var(--bg-hover)]'}`}
        style={{
          backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
          borderColor: active ? 'var(--accent-border)' : 'transparent',
          color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
          fontWeight: active ? 600 : 500
        }}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon
            size={18}
            strokeWidth={active ? 1.9 : 1.75}
            className="shrink-0"
            style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }}
          />
          {!sidebarCollapsed ? <span className="truncate text-[13px]">{label}</span> : null}
        </span>

        {sidebarCollapsed && badgeCount > 0 ? (
          <span
            aria-hidden="true"
            className="absolute top-1.5 right-2 h-1.5 w-1.5 rounded-full"
            style={{
              backgroundColor:
                item.id === 'plan' ? 'var(--status-danger)' : 'var(--status-warn)'
            }}
          />
        ) : null}

        {!sidebarCollapsed && badgeCount > 0 ? (
          <Badge tone={item.id === 'plan' ? 'danger' : 'warn'}>
            {badgeCount > 99 ? '99+' : badgeCount}
          </Badge>
        ) : null}
      </button>
    )
  }

  return (
    <aside
      aria-label={t('nav.main')}
      data-collapsed={sidebarCollapsed ? 'true' : 'false'}
      data-pro-mode={proModeEnabled ? 'on' : 'off'}
      className="flex shrink-0 flex-col justify-between overflow-y-auto overflow-x-hidden border-r select-none transition-[width]"
      style={{
        width: sidebarCollapsed
          ? 'var(--sidebar-collapsed-width, 56px)'
          : 'var(--sidebar-width, 196px)',
        backgroundColor: 'var(--bg-chrome)',
        borderColor: 'var(--border-hairline)',
        transitionDuration: 'var(--duration-normal)'
      }}
    >
      {/* Top: K2 Brand Monogram + 5 Everyday Core Nav Items (+ Collapsible Pro Mode Section) */}
      <div className="flex flex-col gap-3 px-2 pt-3 pb-2">
        <button
          type="button"
          onClick={() => setActiveView('overview')}
          aria-label={t('v1:nav.brandFull')}
          title={t('v1:nav.brandFull')}
          className={`group flex items-center rounded-[8px] transition-colors ${
            sidebarCollapsed ? 'justify-center py-0.5' : 'gap-2.5 px-1.5 py-1 hover:bg-[var(--bg-hover)]'
          }`}
        >
          <span
            className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] border text-[13px] font-semibold tracking-[-0.02em] transition-transform group-hover:scale-[1.03]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)',
              boxShadow: 'inset 0 0.5px 0 var(--surface-rim, rgba(255,255,255,0.12))'
            }}
          >
            {monogramText}
          </span>
          {!sidebarCollapsed ? (
            <span className="flex min-w-0 flex-col text-left">
              <span
                className="truncate text-[13px] font-semibold tracking-[-0.015em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('v1:nav.brandShort')}
              </span>
              <span
                className="truncate font-mono text-[10px] tracking-[0.04em]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {t('v1:nav.brandSub', { defaultValue: 'Gildstep' })}
              </span>
            </span>
          ) : null}
        </button>

        <nav data-testid="sidebar-primary-nav" className="flex flex-col gap-1 pt-1">
          {EVERYDAY_PRIMARY_NAV_ITEMS.map(renderNavButton)}
        </nav>

        <div
          data-testid="sidebar-market-tools-nav"
          className="mt-1 flex flex-col gap-1 border-t pt-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          {!sidebarCollapsed ? (
            <div
              className="px-2.5 pb-0.5 text-[10.5px] font-medium"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('v1:nav.marketTools')}
            </div>
          ) : null}
          {MARKET_TOOLS_NAV_ITEMS.map(renderNavButton)}
        </div>

        {visibleProItems.length > 0 ? (
          <div
            data-testid="sidebar-pro-nav"
            className="mt-1 flex flex-col gap-1 border-t pt-2.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {!sidebarCollapsed ? (
              <div
                className="px-2.5 pb-0.5 text-[10.5px] font-medium"
                style={{ color: 'var(--ink-muted)' }}
              >
                {t('v1:nav.proTools')}
              </div>
            ) : null}
            {visibleProItems.map(renderNavButton)}
          </div>
        ) : null}
      </div>

      {/* Bottom Pinned: Settings + Compact Color/Locale/Theme/Collapse Controls */}
      <div
        className="flex flex-col gap-1 border-t px-2 py-2.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <button
          type="button"
          data-nav-id="settings"
          onClick={() => setActiveView('settings')}
          aria-current={settingsActive ? 'page' : undefined}
          aria-label={settingsLabel}
          title={settingsLabel}
          className={`relative flex h-9 w-full items-center rounded-[8px] border transition-colors ${
            sidebarCollapsed ? 'justify-center px-0' : 'justify-start gap-2.5 px-2.5'
          } ${settingsActive ? '' : 'hover:bg-[var(--bg-hover)]'}`}
          style={{
            backgroundColor: settingsActive ? 'var(--accent-soft)' : 'transparent',
            borderColor: settingsActive ? 'var(--accent-border)' : 'transparent',
            color: settingsActive ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            fontWeight: settingsActive ? 600 : 500
          }}
        >
          <Settings
            size={18}
            strokeWidth={settingsActive ? 1.9 : 1.75}
            className="shrink-0"
            style={{ color: settingsActive ? 'var(--accent)' : 'var(--ink-muted)' }}
          />
          {!sidebarCollapsed ? <span className="truncate text-[13px]">{settingsLabel}</span> : null}
        </button>

        {!sidebarCollapsed ? (
          <button
            type="button"
            onClick={() => void toggleColorConvention()}
            className="flex h-7 w-full items-center justify-between rounded-[6px] px-2.5 text-[11.5px] transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-secondary)' }}
            title={t('nav.colors')}
          >
            <span className="flex items-center gap-1.5">
              <ArrowLeftRight size={13} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
              <span className="truncate">
                {colorConvention === 'cn_red_up' ? t('nav.redUp') : t('nav.greenUp')}
              </span>
            </span>
            <span className="flex items-center gap-1">
              <span
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: 'var(--pnl-up)' }}
              />
              <span
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: 'var(--pnl-down)' }}
              />
            </span>
          </button>
        ) : null}

        <div
          className={`flex items-center gap-1 pt-0.5 ${
            sidebarCollapsed ? 'flex-col' : 'justify-between px-1'
          }`}
        >
          <button
            type="button"
            data-testid="sidebar-locale-toggle"
            onClick={() => void setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN')}
            className="flex h-7 w-full items-center justify-center rounded-[6px] font-mono text-[10.5px] font-semibold tracking-[-0.01em] whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label={t('nav.localeSwitchTitle', {
              defaultValue: 'Switch language (Chinese / English)'
            })}
            title={t('nav.localeSwitchTitle', {
              defaultValue: 'Switch language (Chinese / English)'
            })}
          >
            {sidebarCollapsed
              ? t('nav.localeToggleShort', {
                  defaultValue: locale === 'zh-CN' ? 'EN' : 'ZH'
                })
              : t('nav.localeToggleLabel', {
                  defaultValue: locale === 'zh-CN' ? 'English' : 'ZH'
                })}
          </button>

          <button
            type="button"
            onClick={cycleTheme}
            className="flex h-7 w-full items-center justify-center rounded-[6px] transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-muted)' }}
            aria-label={themeTitle}
            title={themeTitle}
          >
            {themeMode === 'system' ? (
              <Monitor size={15} strokeWidth={1.75} />
            ) : themeMode === 'light' ? (
              <Sun size={15} strokeWidth={1.75} />
            ) : (
              <Moon size={15} strokeWidth={1.75} />
            )}
          </button>

          <button
            type="button"
            onClick={toggleSidebar}
            className="flex h-7 w-full items-center justify-center rounded-[6px] transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-muted)' }}
            aria-label={sidebarCollapsed ? t('nav.expand') : t('nav.collapse')}
            title={sidebarCollapsed ? t('nav.expand') : t('nav.collapse')}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={15} strokeWidth={1.75} />
            ) : (
              <PanelLeftClose size={15} strokeWidth={1.75} />
            )}
          </button>
        </div>
      </div>
    </aside>
  )
}
