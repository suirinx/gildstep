// Core domain primitives, enums, app settings, update & system doctor types for Gildstep.

export const CURRENCIES = ['CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'] as const

export type CurrencyCode = (typeof CURRENCIES)[number]

export const DISPLAY_CURRENCIES = ['CNY', 'USD', 'HKD'] as const

export type DisplayCurrencyCode = (typeof DISPLAY_CURRENCIES)[number]

export const MARKETS = [
  'CN_A',
  'CN_ETF',
  'CN_OTC_FUND',
  'HK',
  'US',
  'JP',
  'KR',
  'CASH_FI',
  'GOLD_CN',
  'GOLD_INTL',
  'CRYPTO',
  'NON_STANDARD'
] as const

export type Market = (typeof MARKETS)[number]

export const ASSET_CLASSES = [
  'equity_cn',
  'equity_hk',
  'equity_us',
  'equity_global',
  'etf',
  'mutual_fund',
  'cash',
  'fixed_income',
  'gold',
  'crypto',
  'bank_wealth',
  'real_estate',
  'liability',
  'other'
] as const

export type AssetClass = (typeof ASSET_CLASSES)[number]

export const NON_INVESTMENT_ASSET_CLASSES = ['real_estate', 'liability'] as const

export type NonInvestmentAssetClass = (typeof NON_INVESTMENT_ASSET_CLASSES)[number]

export function isNonInvestmentAssetClass(assetClass: AssetClass): boolean {
  return assetClass === 'real_estate' || assetClass === 'liability'
}

export const CURRENT_SCHEMA_VERSION = 1 as const

export const ALL_GROUP_SCOPE_KEY = 'ALL' as const

export const PRICE_UNITS = ['share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat'] as const

export type PriceUnit = (typeof PRICE_UNITS)[number]

export const QUOTE_MODES = ['auto', 'manual'] as const

export type QuoteMode = (typeof QUOTE_MODES)[number]

export const SYNC_PROTOCOL_VERSION = 1 as const

export const RULES_VERSION = 1 as const

export const ACCOUNT_TRACKING_MODES = [
  'balance_only',
  'holdings_snapshot',
  'transactions_full'
] as const

export type AccountTrackingMode = (typeof ACCOUNT_TRACKING_MODES)[number]

export const TRACKING_MODES = ['ledger', 'calibration'] as const

export type TrackingMode = (typeof TRACKING_MODES)[number]

export const PORTFOLIO_GROUP_SCOPES = ['investment', 'net_worth_only'] as const

export type PortfolioGroupScope = (typeof PORTFOLIO_GROUP_SCOPES)[number]

export const VIEW_SCOPES = ['net_worth', 'investment'] as const

export type ViewScope = (typeof VIEW_SCOPES)[number]

export type PortfolioScope = ViewScope

export const ACCOUNT_TYPES = [
  'bank',
  'broker',
  'fund_platform',
  'crypto_exchange',
  'credit_card',
  'cash_wallet',
  'other'
] as const

export type AccountType = (typeof ACCOUNT_TYPES)[number]

export const PROXY_MODES = ['system', 'direct', 'custom'] as const

export type ProxyMode = (typeof PROXY_MODES)[number]

export const PROXY_PROTOCOLS = ['http', 'socks5'] as const

export type ProxyProtocol = (typeof PROXY_PROTOCOLS)[number]

export const THEME_MODES = ['system', 'light', 'dark'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export const DENSITY_MODES = ['comfortable', 'compact'] as const

export type DensityMode = (typeof DENSITY_MODES)[number]

export const THEME_PALETTES = [
  'pine-champagne',
  'ivory-daylight',
  'mist-slate',
  'warm-espresso',
  'berry-plum'
] as const

export type ThemePalette = (typeof THEME_PALETTES)[number]

export const QUOTE_REFRESH_INTERVAL_SECONDS = [15, 30, 60, 300] as const

export type QuoteRefreshIntervalSec = (typeof QUOTE_REFRESH_INTERVAL_SECONDS)[number]

export const US_MARKET_DATA_SOURCES = ['public', 'schwab', 'ibkr'] as const

export type UsMarketDataSource = (typeof US_MARKET_DATA_SOURCES)[number]

export const DEFAULT_OVERVIEW_MODULES = [
  'hero_summary',
  'today_focus',
  'holdings_pulse',
  'allocation_buckets',
  'calendar_upcoming',
  'qdii_watch'
] as const

export const COLOR_CONVENTIONS = ['cn_red_up', 'intl_green_up', 'kr_red_blue'] as const

export type ColorConvention = (typeof COLOR_CONVENTIONS)[number]

export const PROFILE_IDS = ['real', 'demo'] as const

export type ProfileId = (typeof PROFILE_IDS)[number]

export interface AppMetaRecord {
  key: string
  valueJson: string
  updatedAt: string
}

export interface ProxyConfig {
  mode: ProxyMode
  protocol: ProxyProtocol
  host: string
  port: number
}

export interface AppSettings {
  schemaVersion: number
  baseCurrency: CurrencyCode
  displayCurrency: DisplayCurrencyCode
  colorConvention: ColorConvention
  theme: ThemeMode
  quoteRefreshIntervalMinutes: number
  proxy: ProxyConfig
  privacyBlurDefault: boolean
  privacyBlurOnUnfocus: boolean
  autoLockIdleMinutes: number
  lockOnSystemSleep: boolean
  obligationReserveWindowDays: number
  activeProfile: ProfileId
  /** Hide window to Windows system tray on close instead of quitting (default false). */
  minimizeToTray?: boolean
  /** Left navigation rail collapsed state (default false = expanded). */
  sidebarCollapsed?: boolean
  /** Visual density preference (default comfortable). */
  densityMode?: DensityMode
  /** Visual theme palette (default pine-champagne). */
  themePalette?: ThemePalette
  /** Enable QDII/OTC intraday reference estimates (default true; isolated from official NAV). */
  qdiiEstimateEnabled?: boolean
  /** Allow online symbol autocomplete under MarketQuotePolicy (default true). */
  allowOnlineSymbolSearch?: boolean
  /** Live quote refresh cadence in seconds (15 / 30 / 60 / 300; default 30). */
  quoteRefreshIntervalSec?: QuoteRefreshIntervalSec
  /** Ordered overview dashboard module ids for customizable home screen. */
  overviewModules?: string[]
  /** Valuation & market calendar timezone (default Asia/Shanghai). */
  valuationTimezone?: string
  /** Auto-translate news/filings to match active UI language (default true; L1 offline only when false). */
  realtimeTranslationEnabled?: boolean
  /** Preferred US market quote & K-line source (default 'public' free Yahoo/EastMoney/Tencent; opt-in 'schwab' or 'ibkr'). */
  usMarketDataSource?: UsMarketDataSource
  /** Default Order Limit = 0 read-only lock blocking broker order submission/replace/cancel until explicitly unlocked (default true). */
  brokerReadOnlyLock?: boolean
  /** Master toggle for credit card feature surfaces & reminders (default true; disabling never deletes data). */
  creditCardFeatureEnabled?: boolean
  /** Toggle for credit card due-date reminders & banners when credit card features are enabled (default true). */
  creditCardRemindersEnabled?: boolean
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  baseCurrency: 'CNY',
  displayCurrency: 'CNY',
  colorConvention: 'cn_red_up',
  theme: 'system',
  quoteRefreshIntervalMinutes: 5,
  proxy: {
    mode: 'system',
    protocol: 'http',
    host: '',
    port: 0
  },
  privacyBlurDefault: false,
  privacyBlurOnUnfocus: false,
  autoLockIdleMinutes: 0,
  lockOnSystemSleep: true,
  obligationReserveWindowDays: 30,
  activeProfile: 'real',
  minimizeToTray: false,
  sidebarCollapsed: false,
  densityMode: 'comfortable',
  themePalette: 'pine-champagne',
  qdiiEstimateEnabled: true,
  allowOnlineSymbolSearch: true,
  quoteRefreshIntervalSec: 30,
  overviewModules: [...DEFAULT_OVERVIEW_MODULES],
  valuationTimezone: 'Asia/Shanghai',
  realtimeTranslationEnabled: true,
  usMarketDataSource: 'public',
  brokerReadOnlyLock: true,
  creditCardFeatureEnabled: true,
  creditCardRemindersEnabled: true
}

export const TRAY_ACTION_TYPES = [
  'toggle_privacy',
  'refresh_quotes',
  'quick_record',
  'lock_app'
] as const

export type TrayActionType = (typeof TRAY_ACTION_TYPES)[number]

export type CredentialSecretState =
  | 'unset'
  | 'available'
  | 'decryption_failed'
  | 'unavailable'
  | 'reauth_required'

export const DATA_HEALTH_GRADES = ['healthy', 'attention', 'degraded'] as const

export type DataHealthGrade = (typeof DATA_HEALTH_GRADES)[number]

export interface GithubUpdateCheckResult {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  releaseName: string | null
  releaseUrl: string | null
  publishedAt: string | null
  releaseNotesSummary: string | null
  checkedAt: string
  status: 'up_to_date' | 'update_available' | 'offline_or_error'
  errorMessage: string | null
  packageUnavailable?: boolean
  installerAssetName?: string | null
  installerAssetUrl?: string | null
  portableAssetName?: string | null
  portableAssetUrl?: string | null
  sha256SumsUrl?: string | null
}

export const APP_UPDATE_STATUSES = [
  'idle',
  'checking',
  'up_to_date',
  'available',
  'downloading',
  'ready_to_install',
  'installing',
  'error'
] as const

export type AppUpdateStatus = (typeof APP_UPDATE_STATUSES)[number]

export interface AppUpdateSettings {
  autoCheckOnStartup: boolean
  autoDownloadUpdates: boolean
}

export interface AppUpdateDownloadState {
  status: AppUpdateStatus
  targetVersion: string | null
  assetName: string | null
  isPortableRuntime: boolean
  downloadedBytes: number
  totalBytes: number | null
  progressPct: number | null
  sha256Verified: boolean
  downloadedPath: string | null
  backupPathBeforeUpgrade: string | null
  errorMessage: string | null
  updatedAt: string
}

export interface AppUpdateStateSnapshot {
  labBuild?: boolean
  settings: AppUpdateSettings
  download: AppUpdateDownloadState
  lastCheck: GithubUpdateCheckResult | null
}

export interface AppUpdateInstallResult {
  folderOpened?: boolean
  launched: boolean
  isPortable: boolean
  backupPath: string | null
  targetPath: string | null
  message: string
}

export type TodayFocusCategory =
  | 'shortfall'
  | 'risk'
  | 'watchlist'
  | 'signal'
  | 'data_quality'
  | 'bill'

export type TodayFocusSeverity = 'danger' | 'warn' | 'accent' | 'ok'

export interface TodayFocusItem {
  id: string
  category: TodayFocusCategory
  severity: TodayFocusSeverity
  title: string
  detail: string
  actionLabel: string
  targetView: 'overview' | 'holdings' | 'rebalance' | 'obligations' | 'journal' | 'alerts' | 'intel' | 'settings'
  targetAssetId?: string | null
  targetSymbol?: string | null
  targetMarket?: Market | null
  containsSensitiveAmount?: boolean
}

export interface TodayFocusSummary {
  generatedAt: string
  dangerCount: number
  warnCount: number
  actionableCount: number
  items: TodayFocusItem[]
}

export type DataCapabilityStatus = 'ok' | 'degraded' | 'missing' | 'idle'
