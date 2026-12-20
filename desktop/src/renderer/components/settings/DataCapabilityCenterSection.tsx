import { useEffect, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Globe,
  HardDrive,
  RefreshCw,
  Rss,
  Server,
  ShieldCheck,
  Stethoscope,
  Terminal,
  XCircle
} from 'lucide-react'
import { formatDate, normalizeLocale } from '@shared/i18n/runtime'
import { fromFxMicros } from '@shared/engine/money'
import type { DataCapabilityStatus, SystemDoctorCheckItem } from '@shared/types/domain'
import { Badge } from '../common/Badge'
import { useAppStore } from '../../stores/useAppStore'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function marketStatusTone(status: DataCapabilityStatus): 'ok' | 'warn' | 'danger' | 'neutral' {
  switch (status) {
    case 'ok':
      return 'ok'
    case 'degraded':
      return 'warn'
    case 'missing':
      return 'danger'
    case 'idle':
    default:
      return 'neutral'
  }
}

function checkStatusTone(status: SystemDoctorCheckItem['status']): 'ok' | 'warn' | 'danger' {
  if (status === 'error') return 'danger'
  if (status === 'warn') return 'warn'
  return 'ok'
}

export interface DataCapabilityCenterSectionProps {
  sectionRef?: RefObject<HTMLElement | null>
}

export function DataCapabilityCenterSection({ sectionRef }: DataCapabilityCenterSectionProps) {
  const { t, i18n } = useTranslation('settings')
  const locale = normalizeLocale(i18n.language)

  const settings = useAppStore((s) => s.settings)
  const dataCapability = useAppStore((s) => s.dataCapability)
  const doctorReport = useAppStore((s) => s.doctorReport)
  const marketCacheStatus = useAppStore((s) => s.marketCacheStatus)
  const loadingDataCapability = useAppStore((s) => s.loadingDataCapability)
  const runningSystemDoctor = useAppStore((s) => s.runningSystemDoctor)
  const rebuildingMarketCache = useAppStore((s) => s.rebuildingMarketCache)
  const syncingBatchOhlcv = useAppStore((s) => s.syncingBatchOhlcv)
  const loadDataCapability = useAppStore((s) => s.loadDataCapability)
  const runSystemDoctor = useAppStore((s) => s.runSystemDoctor)
  const loadMarketCacheStatus = useAppStore((s) => s.loadMarketCacheStatus)
  const rebuildMarketCache = useAppStore((s) => s.rebuildMarketCache)
  const syncBatchOhlcv = useAppStore((s) => s.syncBatchOhlcv)
  const pushToast = useAppStore((s) => s.pushToast)

  useEffect(() => {
    void loadDataCapability()
    void loadMarketCacheStatus()
  }, [loadDataCapability, loadMarketCacheStatus, locale])

  const handleRefreshAll = async () => {
    await Promise.all([loadDataCapability(), loadMarketCacheStatus()])
  }

  const handleRunDoctor = async (includeNetworkProbes: boolean) => {
    await runSystemDoctor({ includeNetworkProbes })
    void loadMarketCacheStatus()
  }

  const handleRebuildCache = async () => {
    const res = await rebuildMarketCache()
    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('doctor.cacheRebuilt') })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('doctor.statusError'), description: res.message })
    }
  }

  const handleSyncBatchOhlcv = async () => {
    const res = await syncBatchOhlcv({
      includeHoldings: true,
      includeWatchlist: true,
      includeBuiltinBenchmarks: true
    })
    if (res && res.ok) {
      pushToast({
        tone: res.data.offlineAborted ? 'warn' : 'ok',
        title: t('doctor.batchSyncDone', {
          ok: res.data.succeededCount,
          total: res.data.requestedCount,
          bars: res.data.totalBarsUpserted
        })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('doctor.statusError'), description: res.message })
    }
  }

  const cap = doctorReport?.capabilityOverview ?? dataCapability
  const baseCurrency = cap?.baseCurrency ?? settings?.baseCurrency ?? 'CNY'

  const formatCheckedTime = (iso: string): string => {
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return iso
    return new Date(ms).toLocaleTimeString(i18n.language, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  }

  const formatTimestamp = (iso: string | null): string => {
    if (!iso) return '--'
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return iso
    return formatDate(locale, iso, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  const marketStatusLabel = (status: DataCapabilityStatus): string => {
    switch (status) {
      case 'ok':
        return t('doctor.statusOk')
      case 'degraded':
        return t('doctor.statusDegraded')
      case 'missing':
        return t('doctor.statusMissing')
      case 'idle':
      default:
        return t('doctor.statusIdle')
    }
  }

  const checkStatusLabel = (status: SystemDoctorCheckItem['status']): string => {
    if (status === 'error') return t('doctor.statusError')
    if (status === 'warn') return t('doctor.statusWarn')
    return t('doctor.statusOk')
  }

  return (
    <section
      ref={sectionRef}
      id="settings-data-doctor"
      className="fv-panel overflow-hidden scroll-mt-4"
      aria-labelledby="settings-data-doctor-heading"
    >
      {/* Section Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Stethoscope size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2
              id="settings-data-doctor-heading"
              className="m-0 text-[13.5px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('doctor.title')}
            </h2>
            {doctorReport ? (
              <Badge tone={checkStatusTone(doctorReport.overallStatus)}>
                {doctorReport.overallStatus === 'error'
                  ? t('doctor.overallError')
                  : doctorReport.overallStatus === 'warn'
                    ? t('doctor.overallWarn')
                    : t('doctor.overallOk')}
              </Badge>
            ) : null}
            {doctorReport ? (
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                {t('doctor.checkedAt', {
                  time: formatCheckedTime(doctorReport.checkedAt),
                  ms: doctorReport.durationMs
                })}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('doctor.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loadingDataCapability || runningSystemDoctor}
            onClick={() => void handleRefreshAll()}
            className="fv-btn !h-7 !text-[12px]"
          >
            <RefreshCw
              size={12.5}
              strokeWidth={1.8}
              className={loadingDataCapability ? 'fv-spin' : ''}
            />
            <span>{t('doctor.refreshCapability')}</span>
          </button>

          <button
            type="button"
            disabled={runningSystemDoctor}
            onClick={() => void handleRunDoctor(false)}
            className="fv-btn fv-btn-primary !h-7 !text-[12px]"
          >
            <Stethoscope size={13} strokeWidth={1.9} />
            <span>{runningSystemDoctor ? t('doctor.runningDoctor') : t('doctor.runDoctor')}</span>
          </button>

          <button
            type="button"
            disabled={runningSystemDoctor}
            onClick={() => void handleRunDoctor(true)}
            className="fv-btn !h-7 !text-[12px]"
          >
            <Globe size={12.5} strokeWidth={1.8} />
            <span>{t('doctor.runWithNetwork')}</span>
          </button>
        </div>
      </div>

      {/* 4-Column Swiss Hairline Summary Strip */}
      <div
        className="grid grid-cols-1 divide-y border-b sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex flex-col gap-1 px-4 py-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            <Database size={13} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <span>{t('doctor.dbCard')}</span>
          </div>
          <div className="text-[12.5px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            {cap
              ? t('doctor.tables', {
                  count: cap.dbSummary.tableCount,
                  schema: cap.dbSummary.schemaVersion
                })
              : '--'}
          </div>
          <div className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            {cap
              ? t('doctor.size', {
                  db: formatBytes(cap.dbSummary.dbSizeBytes),
                  wal: formatBytes(cap.dbSummary.walSizeBytes)
                })
              : '--'}
          </div>
        </div>

        <div className="flex flex-col gap-1 px-4 py-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            <Rss size={13} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <span>{t('doctor.intelCard')}</span>
          </div>
          <div className="text-[12.5px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            {cap
              ? t('doctor.feedsHealthy', {
                  healthy: cap.intelSummary.healthyFeeds,
                  enabled: cap.intelSummary.enabledFeeds
                })
              : '--'}
          </div>
          <div className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            {cap ? `${cap.intelSummary.enabledFeeds} / ${cap.intelSummary.totalFeeds}` : '--'}
          </div>
        </div>

        <div className="flex flex-col gap-1 px-4 py-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            <Terminal size={13} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <span>{t('doctor.agentCard')}</span>
          </div>
          <div className="text-[12.5px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            {cap
              ? t('doctor.cliReady', {
                  count: cap.agentSummary.availableCliCount,
                  mode: cap.agentSummary.privacyMode
                })
              : '--'}
          </div>
          <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {cap?.agentSummary.defaultProvider ?? '--'}
          </div>
        </div>

        <div className="flex flex-col gap-1 px-4 py-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            <Server size={13} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <span>{t('doctor.mcpCard')}</span>
          </div>
          <div className="text-[12.5px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            {cap
              ? cap.mcpSummary.running
                ? t('doctor.mcpRunning', { tools: cap.mcpSummary.toolCount })
                : t('doctor.mcpStopped', { tools: cap.mcpSummary.toolCount })
              : '--'}
          </div>
          <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {cap?.mcpSummary.accessMode ?? '--'}
          </div>
        </div>
      </div>

      {/* Independent Market Cache DB Strip */}
      <div
        data-testid="market-cache-card"
        className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <HardDrive size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('doctor.cacheCard')}
            </span>
            {marketCacheStatus ? (
              <Badge tone={marketCacheStatus.healthy ? 'ok' : 'warn'}>
                {marketCacheStatus.healthy ? t('doctor.statusOk') : t('doctor.statusWarn')}
              </Badge>
            ) : null}
            <span
              className="font-mono-num text-[12px] font-medium tabular-nums"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {marketCacheStatus
                ? t('doctor.cacheStats', {
                    symbols: marketCacheStatus.symbolCount,
                    bars: marketCacheStatus.totalBars,
                    size: formatBytes(
                      marketCacheStatus.cacheSizeBytes + (marketCacheStatus.walSizeBytes || 0)
                    )
                  })
                : '--'}
            </span>
          </div>
          <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('doctor.cacheIsolatedNote')}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="market-cache-batch-sync-btn"
            disabled={syncingBatchOhlcv || rebuildingMarketCache}
            onClick={() => void handleSyncBatchOhlcv()}
            className="fv-btn !h-7 shrink-0 !text-[12px]"
          >
            <RefreshCw
              size={12.5}
              strokeWidth={1.8}
              className={syncingBatchOhlcv ? 'fv-spin' : ''}
            />
            <span>
              {syncingBatchOhlcv ? t('doctor.syncingBatchOhlcv') : t('doctor.syncBatchOhlcv')}
            </span>
          </button>

          <button
            type="button"
            data-testid="rebuild-market-cache-btn"
            disabled={rebuildingMarketCache || syncingBatchOhlcv}
            onClick={() => void handleRebuildCache()}
            className="fv-btn !h-7 shrink-0 !text-[12px]"
          >
            <RefreshCw
              size={12.5}
              strokeWidth={1.8}
              className={rebuildingMarketCache ? 'fv-spin' : ''}
            />
            <span>
              {rebuildingMarketCache ? t('doctor.rebuildingCache') : t('doctor.rebuildCache')}
            </span>
          </button>
        </div>
      </div>

      <div className="space-y-4 p-4">
        {/* System Doctor Checklist */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('doctor.checksTitle')}
          </div>

          {!doctorReport ? (
            <div
              className="rounded-[6px] border border-dashed px-3.5 py-3 text-[12px]"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-secondary)'
              }}
            >
              {t('doctor.checksEmpty')}
            </div>
          ) : (
            <div
              className="divide-y rounded-[6px] border"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {doctorReport.checks.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5 text-[12px]"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    {item.status === 'error' ? (
                      <XCircle
                        size={14}
                        strokeWidth={1.9}
                        className="mt-0.5 shrink-0"
                        style={{ color: 'var(--status-danger)' }}
                      />
                    ) : item.status === 'warn' ? (
                      <AlertTriangle
                        size={14}
                        strokeWidth={1.9}
                        className="mt-0.5 shrink-0"
                        style={{ color: 'var(--status-warn)' }}
                      />
                    ) : (
                      <CheckCircle2
                        size={14}
                        strokeWidth={1.9}
                        className="mt-0.5 shrink-0"
                        style={{ color: 'var(--status-ok)' }}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {item.title}
                        </span>
                        <Badge tone={checkStatusTone(item.status)}>
                          {checkStatusLabel(item.status)}
                        </Badge>
                        {item.latencyMs !== null ? (
                          <span
                            className="font-mono-num text-[11px] tabular-nums"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {t('doctor.latency', { ms: item.latencyMs })}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                        {item.summary}
                      </div>
                      {item.detail ? (
                        <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {item.detail}
                        </div>
                      ) : null}
                      {item.actionHint ? (
                        <div
                          className="mt-1 text-[11.5px] font-medium"
                          style={{ color: 'var(--accent)' }}
                        >
                          {item.actionHint}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Market Quote Sources & Coverage Matrix */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('doctor.marketMatrix')}
          </div>
          <div
            className="overflow-x-auto rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
                  <th className="px-3 py-1.5 text-left font-medium">{t('doctor.colMarket')}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t('doctor.colPrimary')}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t('doctor.colFallback')}</th>
                  <th className="px-3 py-1.5 text-right font-medium">{t('doctor.colCoverage')}</th>
                  <th className="px-3 py-1.5 text-right font-medium">{t('doctor.colFreshness')}</th>
                  <th className="px-3 py-1.5 text-right font-medium">{t('doctor.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {(cap?.markets ?? []).map((row) => (
                  <tr
                    key={row.market}
                    className="border-t transition-colors hover:bg-[var(--bg-subtle)]"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {row.label}
                        </span>
                        <span
                          className="font-mono-num text-[10.5px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {row.market}
                        </span>
                      </div>
                    </td>
                    <td
                      className="px-3 py-1.5 font-mono-num text-[11.5px] whitespace-nowrap"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {row.primarySource}
                    </td>
                    <td
                      className="px-3 py-1.5 font-mono-num text-[11.5px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {row.fallbackSources.length > 0 ? row.fallbackSources.join(' -> ') : '--'}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono-num tabular-nums whitespace-nowrap">
                      {row.trackedAssetCount} / {row.watchlistCount}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono-num tabular-nums whitespace-nowrap">
                      <span style={{ color: 'var(--status-ok)' }}>{row.freshCount}</span>
                      {' / '}
                      <span style={{ color: row.staleCount > 0 ? 'var(--status-warn)' : 'var(--ink-muted)' }}>
                        {row.staleCount}
                      </span>
                      {' / '}
                      <span style={{ color: row.missingCount > 0 ? 'var(--status-danger)' : 'var(--ink-muted)' }}>
                        {row.missingCount}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">
                      <Badge tone={marketStatusTone(row.status)}>
                        {marketStatusLabel(row.status)}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* FX Rate Coverage Table */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('doctor.fxMatrix', { base: baseCurrency })}
          </div>
          <div
            className="overflow-x-auto rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
                  <th className="px-3 py-1.5 text-left font-medium">{t('doctor.colPair')}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t('doctor.colSource')}</th>
                  <th className="px-3 py-1.5 text-right font-medium">{t('doctor.colRate')}</th>
                  <th className="px-3 py-1.5 text-right font-medium">{t('doctor.colUpdated')}</th>
                  <th className="px-3 py-1.5 text-right font-medium">{t('doctor.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {(cap?.fxPairs ?? []).map((fx) => (
                  <tr
                    key={fx.pair}
                    className="border-t transition-colors hover:bg-[var(--bg-subtle)]"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td className="px-3 py-1.5 font-mono-num font-medium whitespace-nowrap">
                      {fx.pair}
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                      <span className="font-mono-num text-[11.5px]">{fx.source ?? '--'}</span>
                      {fx.isManual ? (
                        <Badge tone="warn" className="ml-1.5">
                          {t('fx.manual')}
                        </Badge>
                      ) : null}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono-num tabular-nums whitespace-nowrap">
                      {fx.rateMicros !== null ? fromFxMicros(fx.rateMicros) : '--'}
                    </td>
                    <td
                      className="px-3 py-1.5 text-right text-[11.5px] tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {formatTimestamp(fx.quoteAt)}
                    </td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">
                      <Badge
                        tone={
                          fx.status === 'ok' ? 'ok' : fx.status === 'stale' ? 'warn' : 'danger'
                        }
                      >
                        {fx.status === 'ok'
                          ? t('doctor.statusOk')
                          : fx.status === 'stale'
                            ? t('doctor.statusStale')
                            : t('doctor.statusMissing')}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Privacy-Safe Footer Note */}
        <div
          className="flex items-center gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-muted)'
          }}
        >
          <ShieldCheck size={13.5} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
          <span>{t('doctor.privacySafeNote')}</span>
        </div>
      </div>
    </section>
  )
}
