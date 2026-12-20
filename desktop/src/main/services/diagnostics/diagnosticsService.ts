import fs from 'node:fs'
import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import { getMarketLabels } from '../../../shared/engine/riskExposure'
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_APP_SETTINGS,
  type CurrencyCode,
  type DataCapabilityOverview,
  type DataCapabilityStatus,
  type DbHealthStatus,
  type DetectedAgentProvider,
  type FxCapabilityRow,
  type FxRateRecord,
  type Market,
  type MarketCapabilityRow,
  type ProxyConfig,
  type QuoteCacheRecord,
  type SystemDoctorCheckItem,
  type SystemDoctorReport
} from '../../../shared/types/domain'
import {
  getProfileDbPath,
  getSqliteCompanionPaths,
  type FolioStoragePaths,
  type SqliteEngine
} from '../../db/engine'
import type { DomainRepositories } from '../../db/repositories'
import type { LocalAgentService } from '../agent/localAgentService'
import { MCP_SUPPORTED_TOOLS, type McpService } from '../mcp/mcpService'
import { DEFAULT_QUOTE_ADAPTERS } from '../quotes/adapters'

export interface QuoteProviderTelemetrySnapshot {
  market: Market
  lastSuccessAt: string | null
  lastSourceUsed: string | null
  lastFallbackReason: string | null
  lastErrorAt: string | null
}

export interface DiagnosticsQuoteServiceLike {
  getProviderTelemetry?: () => ReadonlyMap<Market, QuoteProviderTelemetrySnapshot>
}

export interface DiagnosticsServiceDeps {
  getEngine: () => SqliteEngine | null
  getRepos: () => DomainRepositories | null
  getDbHealth: () => DbHealthStatus
  getStoragePaths: () => FolioStoragePaths
  getQuoteService?: () => DiagnosticsQuoteServiceLike | null
  getAgentService?: () => Pick<LocalAgentService, 'getConfig' | 'detectProviders'> | null
  getMcpService?: () => Pick<McpService, 'getSettings' | 'getStatus'> | null
  testProxy?: (config: ProxyConfig) => Promise<{
    reachable: boolean
    latencyMs: number
    message: string
  }>
  nowProvider?: () => Date
}

export const DIAGNOSTICS_CAPABILITY_MARKETS: readonly Market[] = [
  'CN_A',
  'CN_ETF',
  'CN_OTC_FUND',
  'HK',
  'US',
  'JP',
  'KR',
  'GOLD_CN',
  'GOLD_INTL',
  'CRYPTO'
] as const

const STANDARD_FX_CURRENCIES: readonly CurrencyCode[] = ['USD', 'HKD', 'JPY', 'KRW'] as const

const DAY_MS = 86_400_000
const DEFAULT_QUOTE_MAX_AGE_MS = 7 * DAY_MS
const OTC_FUND_QUOTE_MAX_AGE_MS = 10 * DAY_MS
const FX_MAX_AGE_MS = 7 * DAY_MS
const WAL_WARN_BYTES = 64 * 1024 * 1024 // 64 MiB

const PROXY_HOST_RE = /^[a-zA-Z0-9.-]+$|^\[[0-9a-fA-F:]+\]$/

const FALLBACK_MARKET_CHAINS: Readonly<
  Record<Market, { primary: string; fallbacks: readonly string[] }>
> = {
  CN_A: { primary: 'eastmoney_push2', fallbacks: ['tencent_qt'] },
  CN_ETF: { primary: 'eastmoney_push2', fallbacks: ['tencent_qt'] },
  CN_OTC_FUND: { primary: 'eastmoney_otc_nav', fallbacks: ['eastmoney_otc_nav_history'] },
  HK: { primary: 'eastmoney_push2', fallbacks: ['tencent_qt', 'yahoo_v8'] },
  US: { primary: 'eastmoney_push2', fallbacks: ['tencent_qt', 'yahoo_v8'] },
  JP: { primary: 'yahoo_v8', fallbacks: [] },
  KR: { primary: 'yahoo_v8', fallbacks: [] },
  GOLD_CN: { primary: 'eastmoney_push2', fallbacks: [] },
  GOLD_INTL: { primary: 'eastmoney_push2', fallbacks: ['yahoo_v8'] },
  CRYPTO: { primary: 'okx_v5', fallbacks: ['binance_public', 'coingecko'] },
  CASH_FI: { primary: 'manual', fallbacks: [] },
  NON_STANDARD: { primary: 'manual', fallbacks: [] }
}

/**
 * Strips any local filesystem paths, UNC paths, Bearer tokens, or secret-like strings
 * so Diagnostics & System Doctor outputs are strictly privacy-safe.
 */
export function sanitizeDoctorText(input: string): string {
  return input
    .replace(/[A-Za-z]:\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(/\\\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(/(?:\/(?:Users|home|tmp|var|etc|opt|mnt|Volumes|AppData)\/[^\s"'`,;)\]}]+)/gi, '[local-path]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|hf|tok|token|secret|apikey|api_key)[-_:=][A-Za-z0-9._~+/=-]{6,}\b/gi, '[redacted]')
    .trim()
}

function sanitizeDetectedProviders(
  providers: readonly DetectedAgentProvider[]
): DetectedAgentProvider[] {
  return providers.map((p) => ({
    provider: p.provider,
    displayName: sanitizeDoctorText(p.displayName),
    available: Boolean(p.available),
    // Never expose raw local filesystem paths in Diagnostics / System Doctor outputs.
    executablePath: null,
    versionText: p.versionText ? sanitizeDoctorText(p.versionText).slice(0, 64) : null,
    supportsJsonSchema: Boolean(p.supportsJsonSchema),
    reason: p.reason ? sanitizeDoctorText(p.reason).slice(0, 160) : null
  }))
}

function resolveMarketAdapterChain(market: Market): {
  primarySource: string
  fallbackSources: string[]
} {
  const fromRegistry = DEFAULT_QUOTE_ADAPTERS.filter((a) =>
    a.supportedMarkets.includes(market)
  ).map((a) => a.id)
  const deduped: string[] = []
  for (const id of fromRegistry) {
    if (!deduped.includes(id)) deduped.push(id)
  }
  if (deduped.length > 0) {
    return {
      primarySource: deduped[0],
      fallbackSources: deduped.slice(1)
    }
  }
  const fallback = FALLBACK_MARKET_CHAINS[market]
  return {
    primarySource: fallback.primary,
    fallbackSources: [...fallback.fallbacks]
  }
}

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T16:00:00Z` : trimmed
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

function latestIso(a: string | null, b: string | null): string | null {
  const aMs = parseTimestampMs(a)
  const bMs = parseTimestampMs(b)
  if (aMs === null) return b
  if (bMs === null) return a
  return bMs > aMs ? b : a
}

function safeFileSizeBytes(filePath: string): number {
  if (!filePath || filePath === ':memory:') return 0
  try {
    const stat = fs.statSync(filePath)
    return stat.isFile() ? Math.max(0, stat.size) : 0
  } catch {
    return 0
  }
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function isProxyConfigSane(proxy: ProxyConfig): { ok: boolean; reasonEn: string; reasonZh: string } {
  if (proxy.mode === 'system' || proxy.mode === 'direct') {
    return { ok: true, reasonEn: 'Valid configuration', reasonZh: '配置有效' }
  }
  const host = proxy.host.trim()
  if (!host || !PROXY_HOST_RE.test(host)) {
    return {
      ok: false,
      reasonEn: 'Custom proxy host is empty or invalid',
      reasonZh: '自定义代理主机为空或格式无效'
    }
  }
  if (!Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) {
    return {
      ok: false,
      reasonEn: 'Custom proxy port must be an integer between 1 and 65535',
      reasonZh: '自定义代理端口必须为 1–65535 的整数'
    }
  }
  if (proxy.protocol !== 'http' && proxy.protocol !== 'socks5') {
    return {
      ok: false,
      reasonEn: 'Unsupported custom proxy protocol',
      reasonZh: '不支持的代理协议类型'
    }
  }
  return { ok: true, reasonEn: 'Valid custom proxy configuration', reasonZh: '自定义代理配置有效' }
}

function resolveQuoteTimestamp(quote: QuoteCacheRecord, market: Market): number | null {
  if (quote.manualOverridePriceScaled != null && quote.manualOverridePriceScaled > 0) {
    return (
      parseTimestampMs(quote.manualOverrideAt) ??
      parseTimestampMs(quote.fetchedAt) ??
      parseTimestampMs(quote.quoteAt)
    )
  }
  if (market === 'CN_OTC_FUND' && quote.navDate) {
    return (
      parseTimestampMs(quote.navDate) ??
      parseTimestampMs(quote.quoteAt) ??
      parseTimestampMs(quote.fetchedAt)
    )
  }
  return parseTimestampMs(quote.quoteAt) ?? parseTimestampMs(quote.fetchedAt)
}

function hasPositiveQuotePrice(quote: QuoteCacheRecord | undefined): boolean {
  if (!quote) return false
  if (quote.manualOverridePriceScaled != null && quote.manualOverridePriceScaled > 0) {
    return true
  }
  return quote.officialPriceScaled > 0
}

/**
 * Local Data Capability Center & System Doctor service (v0.10.0).
 * Strictly privacy-safe: never exposes account balances, secrets, bearer tokens, or raw local paths.
 */
export class DiagnosticsService {
  private readonly deps: DiagnosticsServiceDeps
  private readonly nowProvider: () => Date
  private lastDetectedProviders: DetectedAgentProvider[] = []

  constructor(deps: DiagnosticsServiceDeps) {
    this.deps = deps
    this.nowProvider = deps.nowProvider ?? (() => new Date())
  }

  public getDataCapabilityOverview(locale: AppLocale = getAppLocale()): DataCapabilityOverview {
    return this.buildCapabilityOverview(locale, this.lastDetectedProviders)
  }

  private buildCapabilityOverview(
    locale: AppLocale,
    detectedProviders: readonly DetectedAgentProvider[]
  ): DataCapabilityOverview {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const generatedAt = now.toISOString()

    const engine = this.deps.getEngine()
    const repos = this.deps.getRepos()
    const dbHealth = this.deps.getDbHealth()
    const storagePaths = this.deps.getStoragePaths()
    const quoteService = this.deps.getQuoteService?.() ?? null
    const agentService = this.deps.getAgentService?.() ?? null
    const mcpService = this.deps.getMcpService?.() ?? null

    let settings = DEFAULT_APP_SETTINGS
    try {
      if (repos && dbHealth.state === 'healthy') {
        settings = repos.portfolio.getSettings()
      }
    } catch {
      settings = DEFAULT_APP_SETTINGS
    }

    const baseCurrency = settings.baseCurrency
    const marketLabels = getMarketLabels(locale)

    const activeAssets = (() => {
      try {
        return repos && dbHealth.state === 'healthy'
          ? repos.portfolio.listAssets({ includeArchived: false })
          : []
      } catch {
        return []
      }
    })()

    const activeAccounts = (() => {
      try {
        return repos && dbHealth.state === 'healthy'
          ? repos.portfolio.listAccounts({ includeArchived: false })
          : []
      } catch {
        return []
      }
    })()

    const quotes = (() => {
      try {
        return repos && dbHealth.state === 'healthy' ? repos.portfolio.getQuotesCache() : []
      } catch {
        return []
      }
    })()

    const fxRates = (() => {
      try {
        return repos && dbHealth.state === 'healthy' ? repos.portfolio.getFxRates() : []
      } catch {
        return []
      }
    })()

    const watchlistItems = (() => {
      try {
        return repos && dbHealth.state === 'healthy' ? repos.portfolio.listWatchlist() : []
      } catch {
        return []
      }
    })()

    const intelFeeds = (() => {
      try {
        return repos && dbHealth.state === 'healthy' ? repos.portfolio.listIntelFeeds() : []
      } catch {
        return []
      }
    })()

    const quoteByAssetId = new Map<string, QuoteCacheRecord>()
    for (const q of quotes) {
      quoteByAssetId.set(q.assetId, q)
    }

    const telemetryMap = quoteService?.getProviderTelemetry?.() ?? null

    const markets: MarketCapabilityRow[] = DIAGNOSTICS_CAPABILITY_MARKETS.map((market) => {
      const chain = resolveMarketAdapterChain(market)
      const maxAgeMs = market === 'CN_OTC_FUND' ? OTC_FUND_QUOTE_MAX_AGE_MS : DEFAULT_QUOTE_MAX_AGE_MS
      const marketAssets = activeAssets.filter((a) => a.market === market)
      const marketWatchlist = watchlistItems.filter((w) => w.market === market)

      let freshCount = 0
      let staleCount = 0
      let missingCount = 0
      let derivedLastSuccessAt: string | null = null
      let derivedLastSource: string | null = null

      for (const asset of marketAssets) {
        const q = quoteByAssetId.get(asset.id)
        if (!hasPositiveQuotePrice(q)) {
          missingCount += 1
          continue
        }
        const quote = q!
        const tsMs = resolveQuoteTimestamp(quote, market)
        if (tsMs === null || nowMs - tsMs > maxAgeMs) {
          staleCount += 1
        } else {
          freshCount += 1
        }
        const candidateIso = quote.fetchedAt || quote.quoteAt
        if (latestIso(derivedLastSuccessAt, candidateIso) === candidateIso) {
          derivedLastSuccessAt = candidateIso
          derivedLastSource = quote.source || null
        }
      }

      for (const item of marketWatchlist) {
        if (item.latestPriceScaled == null || item.latestPriceScaled <= 0) {
          missingCount += 1
          continue
        }
        const tsMs = parseTimestampMs(item.latestQuoteAt)
        if (tsMs === null || nowMs - tsMs > maxAgeMs) {
          staleCount += 1
        } else {
          freshCount += 1
        }
        const candidateIso = item.latestQuoteAt ?? null
        if (latestIso(derivedLastSuccessAt, candidateIso) === candidateIso) {
          derivedLastSuccessAt = candidateIso
          if (!derivedLastSource && item.latestQuoteSource) {
            derivedLastSource = item.latestQuoteSource
          }
        }
      }

      const telemetry = telemetryMap?.get(market) ?? null
      const lastSuccessAt = latestIso(derivedLastSuccessAt, telemetry?.lastSuccessAt ?? null)
      const lastSourceUsed = telemetry?.lastSourceUsed
        ? sanitizeDoctorText(telemetry.lastSourceUsed)
        : derivedLastSource
          ? sanitizeDoctorText(derivedLastSource)
          : null
      const lastFallbackReason = telemetry?.lastFallbackReason
        ? sanitizeDoctorText(telemetry.lastFallbackReason)
        : null

      const totalTracked = marketAssets.length + marketWatchlist.length
      let status: DataCapabilityStatus
      if (totalTracked === 0) {
        status = 'idle'
      } else if (freshCount === 0 && staleCount === 0) {
        status = 'missing'
      } else if (missingCount > 0 || staleCount > 0 || Boolean(lastFallbackReason)) {
        status = 'degraded'
      } else {
        status = 'ok'
      }

      return {
        market,
        label: marketLabels[market] ?? market,
        primarySource: chain.primarySource,
        fallbackSources: chain.fallbackSources,
        trackedAssetCount: marketAssets.length,
        watchlistCount: marketWatchlist.length,
        freshCount,
        staleCount,
        missingCount,
        lastSuccessAt,
        lastSourceUsed,
        lastFallbackReason,
        status
      }
    })

    // Build FX capability rows for all currencies used by active accounts/assets/watchlist
    // plus standard display/benchmark currencies (USD, HKD, JPY, KRW) against baseCurrency.
    const requiredCurrencySet = new Set<CurrencyCode>()
    for (const c of STANDARD_FX_CURRENCIES) {
      if (c !== baseCurrency) requiredCurrencySet.add(c)
    }
    const extraCurrencies: CurrencyCode[] = []
    for (const acc of activeAccounts) {
      if (acc.defaultCurrency !== baseCurrency && !requiredCurrencySet.has(acc.defaultCurrency)) {
        requiredCurrencySet.add(acc.defaultCurrency)
        extraCurrencies.push(acc.defaultCurrency)
      }
    }
    for (const asset of activeAssets) {
      if (asset.currency !== baseCurrency && !requiredCurrencySet.has(asset.currency)) {
        requiredCurrencySet.add(asset.currency)
        extraCurrencies.push(asset.currency)
      }
    }
    for (const item of watchlistItems) {
      if (item.currency !== baseCurrency && !requiredCurrencySet.has(item.currency)) {
        requiredCurrencySet.add(item.currency)
        extraCurrencies.push(item.currency)
      }
    }
    extraCurrencies.sort()

    const orderedCurrencies: CurrencyCode[] = [
      ...STANDARD_FX_CURRENCIES.filter((c) => c !== baseCurrency),
      ...extraCurrencies
    ]

    const fxByPair = new Map<string, FxRateRecord>()
    for (const fx of fxRates) {
      fxByPair.set(fx.pair.toUpperCase(), fx)
    }

    const fxPairs: FxCapabilityRow[] = orderedCurrencies.map((currency) => {
      const pair = `${currency}/${baseCurrency}`
      const direct = fxByPair.get(pair)
      const inverse = !direct ? fxByPair.get(`${baseCurrency}/${currency}`) : undefined
      const record = direct ?? inverse

      if (!record) {
        return {
          pair,
          source: null,
          rateMicros: null,
          quoteAt: null,
          isManual: false,
          isStale: false,
          status: 'missing'
        }
      }

      const isManual = record.manualOverrideMicros != null && record.manualOverrideMicros > 0
      const rawRateMicros = isManual ? record.manualOverrideMicros! : record.rateMicros
      if (!Number.isFinite(rawRateMicros) || rawRateMicros <= 0) {
        return {
          pair,
          source: record.source ? sanitizeDoctorText(record.source) : null,
          rateMicros: null,
          quoteAt: record.quoteAt || null,
          isManual,
          isStale: false,
          status: 'missing'
        }
      }

      const effectiveRateMicros = direct
        ? rawRateMicros
        : Math.max(1, Math.round(1_000_000_000_000 / rawRateMicros))
      const tsMs = parseTimestampMs(record.quoteAt) ?? parseTimestampMs(record.fetchedAt)
      const isStale = tsMs === null ? true : nowMs - tsMs > FX_MAX_AGE_MS

      return {
        pair,
        source: record.source ? sanitizeDoctorText(record.source) : null,
        rateMicros: effectiveRateMicros,
        quoteAt: record.quoteAt || record.fetchedAt || null,
        isManual,
        isStale,
        status: isStale ? 'stale' : 'ok'
      }
    })

    // Intel RSS feeds summary
    let enabledFeeds = 0
    let healthyFeeds = 0
    let pausedFeeds = 0
    let failingFeeds = 0
    let intelLastSuccessAt: string | null = null
    for (const feed of intelFeeds) {
      intelLastSuccessAt = latestIso(intelLastSuccessAt, feed.lastSuccessAt)
      if (!feed.enabled) continue
      enabledFeeds += 1
      const pausedUntilMs = parseTimestampMs(feed.pausedUntil)
      if (pausedUntilMs !== null && pausedUntilMs > nowMs) {
        pausedFeeds += 1
      } else if (feed.lastError && feed.lastError.trim().length > 0) {
        failingFeeds += 1
      } else {
        healthyFeeds += 1
      }
    }

    // Local Agent summary (strictly sanitized — no executable paths)
    const agentConfig = (() => {
      try {
        return agentService?.getConfig() ?? null
      } catch {
        return null
      }
    })()
    const sanitizedProviders = sanitizeDetectedProviders(detectedProviders)
    const availableCliCount = sanitizedProviders.filter(
      (p) => p.available && p.provider !== 'manual_paste'
    ).length

    // Local Read-Only MCP summary (no tokens, no bridge paths)
    const mcpSettings = (() => {
      try {
        return mcpService?.getSettings(locale) ?? null
      } catch {
        return null
      }
    })()
    const mcpStatus = (() => {
      try {
        return mcpService?.getStatus() ?? null
      } catch {
        return null
      }
    })()

    // SQLite DB summary (sizes via fs.statSync, ZERO paths exposed)
    let tableCount = 0
    try {
      if (engine && engine.isOpen()) {
        const row = engine.get<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        )
        tableCount = typeof row?.cnt === 'number' ? row.cnt : 0
      }
    } catch {
      tableCount = 0
    }

    const dbFilePath =
      engine && engine.dbPath && engine.dbPath !== ':memory:'
        ? engine.dbPath
        : getProfileDbPath(storagePaths, dbHealth.profile)
    const companions = getSqliteCompanionPaths(dbFilePath)
    const dbSizeBytes = safeFileSizeBytes(companions.main)
    const walSizeBytes = safeFileSizeBytes(companions.wal)

    return {
      generatedAt,
      baseCurrency,
      proxyMode: settings.proxy.mode,
      markets,
      fxPairs,
      intelSummary: {
        totalFeeds: intelFeeds.length,
        enabledFeeds,
        healthyFeeds,
        pausedFeeds,
        failingFeeds,
        lastSuccessAt: intelLastSuccessAt
      },
      agentSummary: {
        defaultProvider: agentConfig?.preferredProvider ?? 'manual_paste',
        privacyMode: agentConfig?.privacyMode ?? 'privacy_ratio_only',
        availableCliCount,
        detectedProviders: sanitizedProviders
      },
      mcpSummary: {
        enabled: Boolean(mcpStatus?.enabled ?? mcpSettings?.enabled ?? false),
        running: Boolean(mcpStatus?.runningHttp ?? false),
        accessMode: mcpStatus?.accessMode ?? mcpSettings?.accessMode ?? 'privacy_ratio_only',
        toolCount: MCP_SUPPORTED_TOOLS.length,
        bridgeAvailable: Boolean(mcpSettings?.stdioBridgeAvailable ?? false)
      },
      dbSummary: {
        state: dbHealth.state,
        profile: dbHealth.profile,
        schemaVersion: dbHealth.detectedSchemaVersion ?? CURRENT_SCHEMA_VERSION,
        tableCount,
        dbSizeBytes,
        walSizeBytes
      }
    }
  }

  public async runSystemDoctor(options?: {
    includeNetworkProbes?: boolean
    locale?: AppLocale
  }): Promise<SystemDoctorReport> {
    const startMs = Date.now()
    const locale = options?.locale ?? getAppLocale()
    const isZh = locale === 'zh-CN'
    const includeNetworkProbes = options?.includeNetworkProbes === true

    const engine = this.deps.getEngine()
    const repos = this.deps.getRepos()
    const dbHealth = this.deps.getDbHealth()
    const agentService = this.deps.getAgentService?.() ?? null

    // Refresh agent CLI detection before building final capability overview
    const agentCheckStart = Date.now()
    let detectedProviders: DetectedAgentProvider[] = this.lastDetectedProviders
    let agentDetectError: string | null = null
    if (agentService) {
      try {
        detectedProviders = sanitizeDetectedProviders(await agentService.detectProviders())
        this.lastDetectedProviders = detectedProviders
      } catch (err) {
        agentDetectError = sanitizeDoctorText(err instanceof Error ? err.message : 'CLI detection error')
      }
    }
    const agentDetectLatencyMs = Math.max(0, Date.now() - agentCheckStart)

    const capabilityOverview = this.buildCapabilityOverview(locale, detectedProviders)
    const checks: SystemDoctorCheckItem[] = []

    // 1. Database integrity, foreign keys & WAL size
    {
      const t0 = Date.now()
      const { dbSummary } = capabilityOverview
      if (!engine || !engine.isOpen() || dbHealth.state !== 'healthy') {
        checks.push({
          id: 'doctor-database',
          category: 'database',
          title: isZh ? 'SQLite 账本完整性与 WAL' : 'SQLite Ledger Integrity & WAL',
          status: 'error',
          summary: isZh
            ? `账本状态异常（${dbSummary.state}）`
            : `Database state is unhealthy (${dbSummary.state})`,
          detail: isZh
            ? `当前账本配置为 ${dbSummary.profile}，Schema v${dbSummary.schemaVersion}。`
            : `Profile ${dbSummary.profile}, Schema v${dbSummary.schemaVersion}.`,
          latencyMs: Math.max(0, Date.now() - t0),
          actionHint: isZh
            ? '请前往恢复工作台检查隔离备份并从已校验快照恢复。'
            : 'Open the recovery workbench and restore from a verified snapshot.'
        })
      } else {
        try {
          const integrity = engine.pragmaIntegrityCheck()
          const fk = engine.pragmaForeignKeyCheck()
          const walOversized = dbSummary.walSizeBytes > WAL_WARN_BYTES
          const latencyMs = Math.max(0, Date.now() - t0)

          if (!integrity.ok || !fk.ok) {
            checks.push({
              id: 'doctor-database',
              category: 'database',
              title: isZh ? 'SQLite 账本完整性与 WAL' : 'SQLite Ledger Integrity & WAL',
              status: 'error',
              summary: isZh
                ? `完整性或外键校验未通过（外键冲突 ${fk.violations.length} 处）`
                : `Integrity or foreign-key check failed (${fk.violations.length} FK violations)`,
              detail: isZh
                ? `integrity_check=${integrity.ok ? 'ok' : 'failed'}，foreign_key_check=${fk.ok ? 'ok' : fk.violations.length}，共 ${dbSummary.tableCount} 张表。`
                : `integrity_check=${integrity.ok ? 'ok' : 'failed'}, foreign_key_check=${fk.ok ? 'ok' : fk.violations.length}, ${dbSummary.tableCount} tables.`,
              latencyMs,
              actionHint: isZh
                ? '请立即导出加密备份并运行隔离沙箱恢复演练。'
                : 'Export an encrypted backup and run an isolated restore drill immediately.'
            })
          } else if (walOversized) {
            checks.push({
              id: 'doctor-database',
              category: 'database',
              title: isZh ? 'SQLite 账本完整性与 WAL' : 'SQLite Ledger Integrity & WAL',
              status: 'warn',
              summary: isZh
                ? `完整性通过，但 WAL 文件偏大（${formatByteSize(dbSummary.walSizeBytes)}）`
                : `Integrity passed, but WAL size is elevated (${formatByteSize(dbSummary.walSizeBytes)})`,
              detail: isZh
                ? `主库 ${formatByteSize(dbSummary.dbSizeBytes)} · WAL ${formatByteSize(dbSummary.walSizeBytes)} · ${dbSummary.tableCount} 张表 · Schema v${dbSummary.schemaVersion}。`
                : `DB ${formatByteSize(dbSummary.dbSizeBytes)} · WAL ${formatByteSize(dbSummary.walSizeBytes)} · ${dbSummary.tableCount} tables · Schema v${dbSummary.schemaVersion}.`,
              latencyMs,
              actionHint: isZh
                ? '建议创建一次自动快照或重启应用以触发 WAL 检查点回收。'
                : 'Create an automatic snapshot or restart the app to checkpoint the WAL.'
            })
          } else {
            checks.push({
              id: 'doctor-database',
              category: 'database',
              title: isZh ? 'SQLite 账本完整性与 WAL' : 'SQLite Ledger Integrity & WAL',
              status: 'ok',
              summary: isZh
                ? `完整性与外键双检通过（${dbSummary.tableCount} 张表）`
                : `Integrity & foreign-key checks passed (${dbSummary.tableCount} tables)`,
              detail: isZh
                ? `Schema v${dbSummary.schemaVersion} · 主库 ${formatByteSize(dbSummary.dbSizeBytes)} · WAL ${formatByteSize(dbSummary.walSizeBytes)}。`
                : `Schema v${dbSummary.schemaVersion} · DB ${formatByteSize(dbSummary.dbSizeBytes)} · WAL ${formatByteSize(dbSummary.walSizeBytes)}.`,
              latencyMs,
              actionHint: null
            })
          }
        } catch (err) {
          checks.push({
            id: 'doctor-database',
            category: 'database',
            title: isZh ? 'SQLite 账本完整性与 WAL' : 'SQLite Ledger Integrity & WAL',
            status: 'error',
            summary: isZh ? '数据库自检执行失败' : 'Database diagnostic query failed',
            detail: sanitizeDoctorText(err instanceof Error ? err.message : 'PRAGMA error'),
            latencyMs: Math.max(0, Date.now() - t0),
            actionHint: isZh
              ? '请检查账本是否被外部程序锁定或损坏。'
              : 'Verify the ledger is not locked or corrupted.'
          })
        }
      }
    }

    // 2. Proxy configuration & optional fail-closed network reachability probe
    {
      const t0 = Date.now()
      let proxyCfg: ProxyConfig = DEFAULT_APP_SETTINGS.proxy
      try {
        if (repos && dbHealth.state === 'healthy') {
          proxyCfg = repos.portfolio.getSettings().proxy
        }
      } catch {
        proxyCfg = DEFAULT_APP_SETTINGS.proxy
      }
      const sanity = isProxyConfigSane(proxyCfg)
      if (!sanity.ok) {
        checks.push({
          id: 'doctor-proxy',
          category: 'proxy',
          title: isZh ? '行情独立代理会话' : 'Isolated Quotes Proxy Session',
          status: 'error',
          summary: isZh ? sanity.reasonZh : sanity.reasonEn,
          detail: isZh
            ? '自定义代理配置无效时，系统将严格阻断联网请求（fail-closed），绝不降级为直连。'
            : 'Invalid custom proxy settings fail closed and never silently bypass to direct connections.',
          latencyMs: Math.max(0, Date.now() - t0),
          actionHint: isZh
            ? '请在上方代理配置中修正主机名与端口（1–65535），或切换为系统代理/直连。'
            : 'Fix the proxy host/port (1–65535) above or switch to system/direct mode.'
        })
      } else if (includeNetworkProbes && this.deps.testProxy) {
        try {
          const probe = await this.deps.testProxy(proxyCfg)
          const safeMsg = sanitizeDoctorText(probe.message)
          checks.push({
            id: 'doctor-proxy',
            category: 'proxy',
            title: isZh ? '行情独立代理会话（含联网探测）' : 'Isolated Quotes Proxy (Network Probe)',
            status: probe.reachable ? 'ok' : 'warn',
            summary: probe.reachable
              ? isZh
                ? `代理模式 ${proxyCfg.mode} 联网连通正常（${probe.latencyMs} ms）`
                : `Proxy mode "${proxyCfg.mode}" reachable (${probe.latencyMs} ms)`
              : isZh
                ? `代理模式 ${proxyCfg.mode} 暂不可达，保持离线缓存`
                : `Proxy mode "${proxyCfg.mode}" unreachable; retaining offline cache`,
            detail: safeMsg,
            latencyMs: probe.latencyMs,
            actionHint: probe.reachable
              ? null
              : isZh
                ? '请检查本地代理服务或网络连接；自定义代理不可达时绝不静默直连。'
                : 'Check local proxy or network connectivity; fail-closed protection stays active.'
          })
        } catch (err) {
          checks.push({
            id: 'doctor-proxy',
            category: 'proxy',
            title: isZh ? '行情独立代理会话（含联网探测）' : 'Isolated Quotes Proxy (Network Probe)',
            status: 'warn',
            summary: isZh ? '联网探测失败，保持 fail-closed 离线保护' : 'Network probe failed (fail-closed retained)',
            detail: sanitizeDoctorText(err instanceof Error ? err.message : 'Probe error'),
            latencyMs: Math.max(0, Date.now() - t0),
            actionHint: isZh
              ? '检查代理配置或稍后重试联网探测。'
              : 'Verify proxy settings and retry network probe later.'
          })
        }
      } else {
        const modeDesc =
          proxyCfg.mode === 'custom'
            ? `${proxyCfg.protocol.toUpperCase()} ${proxyCfg.host}:${proxyCfg.port}`
            : proxyCfg.mode
        checks.push({
          id: 'doctor-proxy',
          category: 'proxy',
          title: isZh ? '行情独立代理会话' : 'Isolated Quotes Proxy Session',
          status: 'ok',
          summary: isZh
            ? `配置有效（模式：${modeDesc} · 本地检查未发外网请求）`
            : `Configuration valid (mode: ${modeDesc} · local check only)`,
          detail: isZh
            ? '如需实测连通性与延迟，可点击「体检 + 联网连通探测」。'
            : 'Run "Doctor + Network Probes" to test live proxy reachability and latency.',
          latencyMs: Math.max(0, Date.now() - t0),
          actionHint: null
        })
      }
    }

    // 3. Multi-market quotes coverage & freshness
    {
      const t0 = Date.now()
      const totalTracked = capabilityOverview.markets.reduce(
        (acc, m) => acc + m.trackedAssetCount + m.watchlistCount,
        0
      )
      const freshTotal = capabilityOverview.markets.reduce((acc, m) => acc + m.freshCount, 0)
      const staleTotal = capabilityOverview.markets.reduce((acc, m) => acc + m.staleCount, 0)
      const missingTotal = capabilityOverview.markets.reduce((acc, m) => acc + m.missingCount, 0)
      const degradedMarkets = capabilityOverview.markets
        .filter((m) => m.status === 'degraded' || m.status === 'missing')
        .map((m) => m.market)

      let status: 'ok' | 'warn' | 'error' = 'ok'
      if (totalTracked > 0) {
        if (missingTotal > 0 && freshTotal === 0) {
          status = 'error'
        } else if (missingTotal > 0 || staleTotal > 0 || degradedMarkets.length > 0) {
          status = 'warn'
        }
      }

      checks.push({
        id: 'doctor-quotes',
        category: 'quotes',
        title: isZh ? '跨市场行情覆盖与新鲜度' : 'Multi-Market Quote Coverage & Freshness',
        status,
        summary:
          totalTracked === 0
            ? isZh
              ? '当前尚无追踪持仓或观察池标的'
              : 'No tracked holdings or watchlist instruments yet'
            : isZh
              ? `新鲜 ${freshTotal} / 过期 ${staleTotal} / 缺价 ${missingTotal}（共 ${totalTracked} 项）`
              : `Fresh ${freshTotal} / Stale ${staleTotal} / Missing ${missingTotal} (${totalTracked} tracked)`,
        detail:
          degradedMarkets.length > 0
            ? isZh
              ? `需关注市场：${degradedMarkets.join(', ')}。`
              : `Markets needing attention: ${degradedMarkets.join(', ')}.`
            : isZh
              ? `已覆盖 ${capabilityOverview.markets.length} 类市场源（含 JP/KR）。`
              : `Monitoring ${capabilityOverview.markets.length} market quote chains (including JP/KR).`,
        latencyMs: Math.max(0, Date.now() - t0),
        actionHint:
          status === 'ok'
            ? null
            : isZh
              ? '按快捷键 R 刷新行情，或检查对应市场代码与代理连通性。'
              : 'Press R to refresh quotes or inspect symbols and proxy reachability.'
      })
    }

    // 4. Multi-currency FX rate coverage
    {
      const t0 = Date.now()
      const totalPairs = capabilityOverview.fxPairs.length
      const okPairs = capabilityOverview.fxPairs.filter((f) => f.status === 'ok').length
      const stalePairs = capabilityOverview.fxPairs.filter((f) => f.status === 'stale')
      const missingPairs = capabilityOverview.fxPairs.filter((f) => f.status === 'missing')

      const activePortfolioCurrencies = new Set<CurrencyCode>()
      try {
        if (repos && dbHealth.state === 'healthy') {
          for (const acc of repos.portfolio.listAccounts({ includeArchived: false })) {
            if (acc.defaultCurrency !== capabilityOverview.baseCurrency) {
              activePortfolioCurrencies.add(acc.defaultCurrency)
            }
          }
          for (const a of repos.portfolio.listAssets({ includeArchived: false })) {
            if (a.currency !== capabilityOverview.baseCurrency) {
              activePortfolioCurrencies.add(a.currency)
            }
          }
        }
      } catch {
        // ignore
      }

      const missingRequiredPairs = missingPairs.filter((f) => {
        const fromCcy = f.pair.split('/')[0] as CurrencyCode
        return activePortfolioCurrencies.has(fromCcy)
      })

      let status: 'ok' | 'warn' | 'error' = 'ok'
      if (missingRequiredPairs.length > 0 && okPairs === 0) {
        status = 'error'
      } else if (missingPairs.length > 0 || stalePairs.length > 0) {
        status = 'warn'
      }

      checks.push({
        id: 'doctor-fx',
        category: 'fx',
        title: isZh ? '多币种汇率覆盖' : 'Multi-Currency FX Coverage',
        status,
        summary: isZh
          ? `正常 ${okPairs} / 陈旧 ${stalePairs.length} / 缺失 ${missingPairs.length}（基准币 ${capabilityOverview.baseCurrency}）`
          : `Healthy ${okPairs} / Stale ${stalePairs.length} / Missing ${missingPairs.length} (base ${capabilityOverview.baseCurrency})`,
        detail:
          missingPairs.length > 0 || stalePairs.length > 0
            ? isZh
              ? `受影响货币对：${[...missingPairs, ...stalePairs].map((p) => p.pair).join(', ')}。`
              : `Affected pairs: ${[...missingPairs, ...stalePairs].map((p) => p.pair).join(', ')}.`
            : isZh
              ? `全部 ${totalPairs} 个外币货币对汇率均在 7 天有效期内。`
              : `All ${totalPairs} foreign currency pairs are within the 7-day freshness window.`,
        latencyMs: Math.max(0, Date.now() - t0),
        actionHint:
          status === 'ok'
            ? null
            : isZh
              ? '按 R 同步最新汇率，或在「手动汇率覆写」中临时配置离线汇率。'
              : 'Press R to sync exchange rates or configure an offline manual FX override.'
      })
    }

    // 5. Intel RSS feeds health
    {
      const t0 = Date.now()
      const { intelSummary } = capabilityOverview
      let status: 'ok' | 'warn' | 'error' = 'ok'
      if (intelSummary.enabledFeeds > 0 && intelSummary.failingFeeds === intelSummary.enabledFeeds) {
        status = 'error'
      } else if (intelSummary.failingFeeds > 0 || intelSummary.pausedFeeds > 0) {
        status = 'warn'
      }

      checks.push({
        id: 'doctor-intel',
        category: 'intel',
        title: isZh ? 'RSS 市场情报源状态' : 'Market Intel RSS Feeds',
        status,
        summary: isZh
          ? `启用 ${intelSummary.enabledFeeds}/${intelSummary.totalFeeds} · 正常 ${intelSummary.healthyFeeds} · 暂停 ${intelSummary.pausedFeeds} · 异常 ${intelSummary.failingFeeds}`
          : `Enabled ${intelSummary.enabledFeeds}/${intelSummary.totalFeeds} · Healthy ${intelSummary.healthyFeeds} · Paused ${intelSummary.pausedFeeds} · Failing ${intelSummary.failingFeeds}`,
        detail:
          intelSummary.enabledFeeds === 0
            ? isZh
              ? '当前未启用任何 RSS 订阅源。'
              : 'No RSS intelligence feeds are currently enabled.'
            : isZh
              ? `最近成功拉取：${intelSummary.lastSuccessAt ?? '尚未同步'}。`
              : `Last successful fetch: ${intelSummary.lastSuccessAt ?? 'Not synced yet'}.`,
        latencyMs: Math.max(0, Date.now() - t0),
        actionHint:
          status === 'ok'
            ? null
            : isZh
              ? '前往「市场情报」视图检查异常订阅源或手动刷新。'
              : 'Open Market Intelligence to inspect failing or paused RSS feeds.'
      })
    }

    // 6. Local Agent CLI availability & conservative privacy mode
    {
      const { agentSummary } = capabilityOverview
      const cliSummaryList = agentSummary.detectedProviders
        .filter((p) => p.provider !== 'manual_paste')
        .map((p) => `${p.provider}:${p.available ? 'ready' : 'unavailable'}`)
        .join(', ')

      let status: 'ok' | 'warn' | 'error' = 'ok'
      if (agentDetectError) {
        status = 'warn'
      } else if (agentSummary.privacyMode === 'full_amounts') {
        status = 'warn'
      } else if (
        agentSummary.defaultProvider !== 'manual_paste' &&
        agentSummary.availableCliCount === 0
      ) {
        status = 'warn'
      }

      checks.push({
        id: 'doctor-agent',
        category: 'agent',
        title: isZh ? '本机 Agent CLI 与隐私模式' : 'Local Agent CLI & Privacy Mode',
        status,
        summary: isZh
          ? `检测到 ${agentSummary.availableCliCount} 个可用 CLI · 默认 ${agentSummary.defaultProvider} · 隐私模式 ${agentSummary.privacyMode}`
          : `${agentSummary.availableCliCount} CLI detected · Default ${agentSummary.defaultProvider} · Privacy ${agentSummary.privacyMode}`,
        detail: agentDetectError
          ? agentDetectError
          : cliSummaryList || (isZh ? '仅启用手动复制/粘贴模式。' : 'Manual copy/paste mode active.'),
        latencyMs: agentDetectLatencyMs,
        actionHint:
          agentSummary.privacyMode === 'full_amounts'
            ? isZh
              ? '当前为完整金额模式；如偏好更保守边界，建议切换为比例脱敏模式 (privacy_ratio_only)。'
              : 'Full-amounts mode is enabled; switch to privacy_ratio_only for stricter privacy.'
            : status === 'warn'
              ? isZh
                ? '未检测到所选本机 CLI，可在决策工作台使用手动复制/粘贴或配置自定义 CLI。'
                : 'Configured CLI not detected; use manual paste or configure a local CLI binary.'
              : null
      })
    }

    // 7. Local Read-Only MCP status
    {
      const t0 = Date.now()
      const { mcpSummary } = capabilityOverview
      let status: 'ok' | 'warn' | 'error' = 'ok'
      if (mcpSummary.enabled && mcpSummary.accessMode === 'full_amounts') {
        status = 'warn'
      } else if (mcpSummary.enabled && !mcpSummary.running && !mcpSummary.bridgeAvailable) {
        status = 'warn'
      }

      checks.push({
        id: 'doctor-mcp',
        category: 'mcp',
        title: isZh ? '本机只读 MCP 服务边界' : 'Local Read-Only MCP Boundary',
        status,
        summary: mcpSummary.enabled
          ? isZh
            ? `已启用（${mcpSummary.running ? 'HTTP 监听中' : 'HTTP 未监听'} · ${mcpSummary.toolCount} 项只读工具 · ${mcpSummary.accessMode}）`
            : `Enabled (${mcpSummary.running ? 'HTTP listening' : 'HTTP stopped'} · ${mcpSummary.toolCount} read-only tools · ${mcpSummary.accessMode})`
          : isZh
            ? `默认关闭（安全 · ${mcpSummary.toolCount} 项只读工具就绪）`
            : `Default OFF (secure · ${mcpSummary.toolCount} read-only tools available)`,
        detail: isZh
          ? `Stdio 桥接脚本：${mcpSummary.bridgeAvailable ? '可用' : '未就绪'} · 严禁任何账本写入。`
          : `Stdio bridge: ${mcpSummary.bridgeAvailable ? 'available' : 'unavailable'} · Ledger writes strictly blocked.`,
        latencyMs: Math.max(0, Date.now() - t0),
        actionHint:
          mcpSummary.enabled && mcpSummary.accessMode === 'full_amounts'
            ? isZh
              ? '当前允许本机 MCP 读取完整金额，不使用时建议切回比例模式或关闭。'
              : 'Full-amounts MCP exposure is enabled; switch back to ratio-only when unneeded.'
            : status === 'warn'
              ? isZh
                ? 'MCP 已启用但 HTTP 端点与 Stdio 桥接均未就绪，请检查本机 MCP 设置。'
                : 'MCP is enabled but neither HTTP listener nor stdio bridge is ready.'
              : null
      })
    }

    const overallStatus: 'ok' | 'warn' | 'error' = checks.some((c) => c.status === 'error')
      ? 'error'
      : checks.some((c) => c.status === 'warn')
        ? 'warn'
        : 'ok'

    return {
      checkedAt: this.nowProvider().toISOString(),
      overallStatus,
      durationMs: Math.max(0, Date.now() - startMs),
      checks,
      capabilityOverview
    }
  }
}
