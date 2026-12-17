import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Activity, CheckCircle2, Globe, RefreshCw, XCircle } from 'lucide-react'
import type { MarketDataSourcePreference } from '@shared/types/domain'
import type { MarketDataSourceProbeResult } from '@shared/schemas/round5PreloadTypes'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

export const MARKET_DATA_SOURCE_CARDS: ReadonlyArray<{
  id: MarketDataSourcePreference
  titleKey: string
  descKey: string
}> = [
  { id: 'auto', titleKey: 'r7.dataSource.prefAutoTitle', descKey: 'r7.dataSource.prefAutoDesc' },
  { id: 'tencent', titleKey: 'r7.dataSource.prefTencentTitle', descKey: 'r7.dataSource.prefTencentDesc' },
  { id: 'yahoo', titleKey: 'r7.dataSource.prefYahooTitle', descKey: 'r7.dataSource.prefYahooDesc' },
  { id: 'eastmoney', titleKey: 'r7.dataSource.prefEastmoneyTitle', descKey: 'r7.dataSource.prefEastmoneyDesc' }
] as const

export interface DataSourceSwitcherSectionProps {
  initialProbeResult?: MarketDataSourceProbeResult | null
}

export function DataSourceSwitcherSection({
  initialProbeResult = null
}: DataSourceSwitcherSectionProps) {
  const { t, i18n } = useTranslation('v1')
  const preference = useAppStore((s) => s.marketDataSourcePreference)
  const setPreferenceLocal = useAppStore((s) => s.setMarketDataSourcePreferenceLocal)
  const pushToast = useAppStore((s) => s.pushToast)

  const [savingPref, setSavingPref] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<MarketDataSourceProbeResult | null>(
    initialProbeResult
  )

  useEffect(() => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5 || typeof r5.getMarketDataSourcePreference !== 'function') return
    let cancelled = false
    void r5
      .getMarketDataSourcePreference()
      .then((res) => {
        if (!cancelled && res && res.ok && res.data?.preference) {
          setPreferenceLocal(res.data.preference)
        }
      })
      .catch(() => {
        // Keep store default
      })
    return () => {
      cancelled = true
    }
  }, [setPreferenceLocal])

  const handleSelectPreference = async (next: MarketDataSourcePreference) => {
    if (savingPref) return
    setPreferenceLocal(next)
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5 || typeof r5.setMarketDataSourcePreference !== 'function') return
    setSavingPref(true)
    try {
      const res = await r5.setMarketDataSourcePreference({ preference: next })
      if (res && res.ok) {
        setPreferenceLocal(res.data.preference)
        pushToast({ tone: 'ok', title: t('r7.dataSource.prefSavedToast') })
      } else if (res && !res.ok) {
        pushToast({ tone: 'danger', title: res.message })
      }
    } finally {
      setSavingPref(false)
    }
  }

  const handleRunProbe = async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5 || typeof r5.probeMarketDataSources !== 'function' || probing) return
    setProbing(true)
    try {
      const res = await r5.probeMarketDataSources()
      if (res && res.ok) {
        setProbeResult(res.data)
      } else if (res && !res.ok) {
        pushToast({ tone: 'warn', title: res.message })
      }
    } finally {
      setProbing(false)
    }
  }

  const isEn = i18n.language === 'en'

  return (
    <section
      data-testid="data-source-switcher-section"
      className="fv-panel overflow-hidden"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex items-center gap-2">
          <Globe size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <div>
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r7.dataSource.switcherTitle')}
            </h2>
            <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r7.dataSource.switcherSubtitle')}
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="data-source-probe-btn"
          disabled={probing}
          onClick={() => void handleRunProbe()}
          className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
        >
          {probing ? (
            <RefreshCw size={12} strokeWidth={1.9} className="fv-spin" />
          ) : (
            <Activity size={12} strokeWidth={1.9} />
          )}
          <span>{probing ? t('r7.dataSource.probingBtn') : t('r7.dataSource.probeBtn')}</span>
        </button>
      </div>

      <div className="flex flex-col gap-3.5 p-4">
        <div
          role="radiogroup"
          aria-label={t('r7.dataSource.switcherTitle')}
          className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
        >
          {MARKET_DATA_SOURCE_CARDS.map((card) => {
            const active = preference === card.id
            return (
              <button
                key={card.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`data-source-card-${card.id}`}
                data-active={active ? 'true' : 'false'}
                disabled={savingPref}
                onClick={() => void handleSelectPreference(card.id)}
                className="flex flex-col items-start gap-1 rounded-[8px] border p-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-hairline)'
                }}
              >
                <div className="flex w-full items-center justify-between gap-1.5">
                  <span
                    className="text-[12.5px] font-semibold"
                    style={{ color: active ? 'var(--accent)' : 'var(--ink-primary)' }}
                  >
                    {t(card.titleKey)}
                  </span>
                  {active ? <Badge tone="accent">{t('r7.dataSource.activeBadge')}</Badge> : null}
                </div>
                <span className="text-[11px] leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                  {t(card.descKey)}
                </span>
              </button>
            )
          })}
        </div>

        {probeResult && probeResult.sources.length > 0 ? (
          <div
            data-testid="data-source-probe-results"
            className="overflow-x-auto rounded-[8px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr
                  className="border-b text-[11px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-3 py-2">{t('r7.dataSource.colProvider')}</th>
                  <th className="px-3 py-2">{t('r7.dataSource.colStatus')}</th>
                  <th className="px-3 py-2 text-right">{t('r7.dataSource.colLatency')}</th>
                  <th className="px-3 py-2">{t('r7.dataSource.colDetail')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {probeResult.sources.map((src) => (
                  <tr key={src.id} data-testid={`data-source-probe-row-${src.id}`}>
                    <td className="px-3 py-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {isEn ? src.nameEn : src.nameZh}
                    </td>
                    <td className="px-3 py-2">
                      {src.ok ? (
                        <Badge tone="ok">
                          <span className="inline-flex items-center gap-1">
                            <CheckCircle2 size={11} />
                            <span>HTTP {src.httpStatus ?? 200}</span>
                          </span>
                        </Badge>
                      ) : (
                        <Badge tone="danger">
                          <span className="inline-flex items-center gap-1">
                            <XCircle size={11} />
                            <span>{src.httpStatus ? `HTTP ${src.httpStatus}` : t('r7.dataSource.unreachable')}</span>
                          </span>
                        </Badge>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                      {src.latencyMs} ms
                    </td>
                    <td className="max-w-[260px] truncate px-3 py-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {src.errorMessage ?? src.endpointUrl}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </section>
  )
}
