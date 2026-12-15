import { useTranslation } from 'react-i18next'
import {
  ArrowLeftRight,
  Bell,
  BookOpen,
  Briefcase,
  CreditCard,
  Flame,
  LayoutDashboard,
  Monitor,
  Moon,
  Newspaper,
  PanelLeftClose,
  PanelLeftOpen,
  Scale,
  Settings,
  Sun
} from 'lucide-react'
import { useAppStore, type NavViewId } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

interface NavItemDef {
  id: NavViewId
  icon: typeof LayoutDashboard
  advancedGroup?: 'alertsJournalNav' | 'shortTerm'
}

const PRIMARY_NAV_ITEMS: readonly NavItemDef[] = [
  { id: 'overview', icon: LayoutDashboard },
  { id: 'holdings', icon: Briefcase },
  { id: 'rebalance', icon: Scale },
  { id: 'obligations', icon: CreditCard },
  { id: 'intel', icon: Newspaper },
  { id: 'journal', icon: BookOpen, advancedGroup: 'alertsJournalNav' },
  { id: 'alerts', icon: Bell, advancedGroup: 'alertsJournalNav' },
  { id: 'short_term', icon: Flame, advancedGroup: 'shortTerm' }
] as const

export function Sidebar() {
  const { t } = useTranslation('shell')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const setLocale = useAppStore((s) => s.setLocale)
  const activeView = useAppStore((s) => s.activeView)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const advancedModules = useAppStore((s) => s.advancedModules)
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

  const visibleNavItems = PRIMARY_NAV_ITEMS.filter((item) => {
    if (!item.advancedGroup) return true
    if (activeView === item.id) return true
    return Boolean(advancedModules?.[item.advancedGroup])
  })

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

  const monogramText = locale === 'zh-CN' ? t('brand').slice(0, 1) : 'HF'
  const settingsActive = activeView === 'settings'
  const settingsLabel = t('nav.settings')

  return (
    <aside
      aria-label={t('nav.main')}
      data-collapsed={sidebarCollapsed ? 'true' : 'false'}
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
      {/* Top: Warm-Brass 30x30 Monogram + 5 Core Nav Icons (+ optional advanced entries) */}
      <div className="flex flex-col gap-3 px-2 pt-3 pb-2">
        <button
          type="button"
          onClick={() => setActiveView('overview')}
          aria-label={t('brand')}
          title={t('brand')}
          className={`group flex items-center rounded-[8px] transition-colors ${
            sidebarCollapsed ? 'justify-center py-0.5' : 'gap-2.5 px-1.5 py-1 hover:bg-[var(--bg-hover)]'
          }`}
        >
          <span
            className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] border text-[13.5px] font-semibold tracking-[-0.02em] transition-transform group-hover:scale-[1.03]"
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
                {t('brand')}
              </span>
              <span
                className="truncate font-mono text-[10px] tracking-[0.04em] uppercase"
                style={{ color: 'var(--ink-muted)' }}
              >
                Gildstep
              </span>
            </span>
          ) : null}
        </button>

        <nav className="flex flex-col gap-1 pt-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon
            const label = t('nav.' + item.id)
            const active = activeView === item.id
            const badgeCount =
              item.id === 'alerts'
                ? unreadAlertsCount
                : item.id === 'obligations'
                  ? overdueOrShortfallCount
                  : item.id === 'short_term'
                    ? pendingConfirmCount
                    : 0

            return (
              <button
                key={item.id}
                type="button"
                data-nav-id={item.id}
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
                  {!sidebarCollapsed ? (
                    <span className="truncate text-[13px]">{label}</span>
                  ) : null}
                </span>

                {sidebarCollapsed && badgeCount > 0 ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-2 h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor:
                        item.id === 'obligations' ? 'var(--status-danger)' : 'var(--status-warn)'
                    }}
                  />
                ) : null}

                {!sidebarCollapsed && badgeCount > 0 ? (
                  <Badge tone={item.id === 'obligations' ? 'danger' : 'warn'}>
                    {badgeCount > 99 ? '99+' : badgeCount}
                  </Badge>
                ) : null}
              </button>
            )
          })}
        </nav>
      </div>

      {/* Bottom Pinned: Settings + Compact Theme + Expand/Collapse Rail */}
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
          {!sidebarCollapsed ? (
            <span className="truncate text-[13px]">{settingsLabel}</span>
          ) : null}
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
                  defaultValue: 'EN / ZH'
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
