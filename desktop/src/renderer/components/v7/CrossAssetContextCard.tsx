import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Globe, Newspaper, RefreshCw } from 'lucide-react'
import type {
  CrossAssetFactorDirection,
  CrossAssetFactorSignal,
  CrossAssetMacroRegime,
  SymbolCatalystSentimentHint
} from '@shared/types/domain'
import type { GetCrossAssetContextResult } from '@shared/types/ipc'
import { formatDate, formatNumber, type AppLocale } from '@shared/i18n/runtime'
import { Badge, type BadgeTone } from '../common/Badge'

export interface CrossAssetContextCardProps {
  context: GetCrossAssetContextResult | null
  loading: boolean
  locale: AppLocale
  privacyBlur: boolean
  onRefresh: () => void
  initialNewsflashOpen?: boolean
  /** Optional localized heading override (e.g. plain Beginner Simple-Mode title) */
  titleOverride?: string
}

function macroRegimeTone(regime: CrossAssetMacroRegime): BadgeTone {
  switch (regime) {
    case 'risk_on':
      return 'ok'
    case 'tightening':
      return 'warn'
    case 'risk_off':
    case 'stagflation_watch':
      return 'danger'
    case 'neutral':
    case 'unavailable':
    default:
      return 'neutral'
  }
}

function factorDirectionTone(direction: CrossAssetFactorDirection): BadgeTone {
  switch (direction) {
    case 'tailwind':
      return 'ok'
    case 'headwind':
      return 'danger'
    case 'neutral':
    case 'unavailable':
    default:
      return 'neutral'
  }
}

function newsflashSentimentTone(hint: SymbolCatalystSentimentHint): BadgeTone {
  switch (hint) {
    case 'positive':
      return 'ok'
    case 'caution':
      return 'warn'
    case 'neutral':
    default:
      return 'neutral'
  }
}

function formatFactorValue(locale: AppLocale, factor: CrossAssetFactorSignal): string {
  if (factor.value === null || !Number.isFinite(factor.value)) return '--'
  const num = formatNumber(locale, factor.value, {
    minimumFractionDigits: factor.id === 'equity_breadth' ? 0 : 2,
    maximumFractionDigits: factor.id === 'equity_breadth' ? 1 : 2
  })
  if (factor.id === 'us10y' || factor.id === 'equity_breadth') {
    return `${num}%`
  }
  return num
}

function formatFactorDelta(factor: CrossAssetFactorSignal): string | null {
  if (factor.changeBps === null || !Number.isFinite(factor.changeBps)) return null
  const sign = factor.changeBps > 0 ? '+' : ''
  if (factor.id === 'us10y') {
    return `${sign}${factor.changeBps} bps`
  }
  return `${sign}${(factor.changeBps / 100).toFixed(2)}%`
}

export function CrossAssetContextCard({
  context,
  loading,
  locale,
  privacyBlur,
  onRefresh,
  initialNewsflashOpen = false,
  titleOverride
}: CrossAssetContextCardProps) {
  const { t } = useTranslation('intel')
  const [newsflashOpen, setNewsflashOpen] = useState(initialNewsflashOpen)

  const macroRegimeLabel = (regime: CrossAssetMacroRegime): string => {
    switch (regime) {
      case 'risk_on':
        return t('crossAssetRegimeRiskOn')
      case 'neutral':
        return t('crossAssetRegimeNeutral')
      case 'tightening':
        return t('crossAssetRegimeTightening')
      case 'risk_off':
        return t('crossAssetRegimeRiskOff')
      case 'stagflation_watch':
        return t('crossAssetRegimeStagflation')
      case 'unavailable':
      default:
        return t('crossAssetRegimeUnavailable')
    }
  }

  const directionLabel = (direction: CrossAssetFactorDirection): string => {
    switch (direction) {
      case 'tailwind':
        return t('crossAssetDirTailwind')
      case 'headwind':
        return t('crossAssetDirHeadwind')
      case 'neutral':
        return t('crossAssetDirNeutral')
      case 'unavailable':
      default:
        return t('crossAssetDirUnavailable')
    }
  }

  const transmissionSummary = context
    ? locale === 'zh-CN'
      ? context.marketTransmissionSummaryZh || context.marketTransmissionSummary
      : context.marketTransmissionSummary
    : ''

  const newsflashItems = context?.marketNewsflash ?? []

  return (
    <section
      data-testid="cross-asset-context-card"
      data-macro-regime={context?.macroRegime ?? 'none'}
      className="fv-panel overflow-hidden !p-0"
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Globe size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3 className="m-0 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {titleOverride ?? t('crossAssetTitle')}
          </h3>
          {context ? (
            <>
              <span
                data-testid="cross-asset-regime-badge"
                data-macro-regime={context.macroRegime}
              >
                <Badge tone={macroRegimeTone(context.macroRegime)}>
                  {macroRegimeLabel(context.macroRegime)}
                </Badge>
              </span>
              <Badge tone="neutral">
                <span className="font-mono tabular-nums">
                  {t('crossAssetCoverage', {
                    available: context.availableCount,
                    total: context.totalFactors
                  })}
                </span>
              </Badge>
            </>
          ) : null}
        </div>

        <button
          type="button"
          data-testid="cross-asset-refresh-btn"
          disabled={loading}
          onClick={onRefresh}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <RefreshCw size={12} strokeWidth={1.85} className={loading ? 'fv-spin' : ''} />
          <span>{loading ? t('crossAssetRefreshing') : t('crossAssetRefreshBtn')}</span>
        </button>
      </div>

      <div className="space-y-3 p-3.5">
        {!context ? (
          <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('crossAssetEmpty')}
          </div>
        ) : (
          <>
            {/* 6 Cross-Asset Factor Direction Pills */}
            <div
              data-testid="cross-asset-factors-grid"
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
            >
              {context.factors.map((factor) => {
                const factorName = locale === 'zh-CN' ? factor.labelZh : factor.label
                const impactNote = locale === 'zh-CN' ? factor.impactNoteZh : factor.impactNote
                const delta = formatFactorDelta(factor)
                return (
                  <div
                    key={factor.id}
                    data-testid={`cross-asset-factor-${factor.id}`}
                    data-factor-direction={factor.direction}
                    title={impactNote}
                    className="flex flex-col justify-between gap-1.5 rounded-[5px] border px-2.5 py-2"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-subtle)'
                    }}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <span
                        className="text-[11px] font-medium leading-tight"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {factorName}
                      </span>
                      <Badge tone={factorDirectionTone(factor.direction)} className="shrink-0 !text-[10px]">
                        {directionLabel(factor.direction)}
                      </Badge>
                    </div>
                    <div className="flex items-baseline justify-between gap-1 font-mono tabular-nums">
                      <span
                        className="text-[13px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {formatFactorValue(locale, factor)}
                      </span>
                      {delta ? (
                        <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {delta}
                        </span>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Bilingual Market Transmission Summary */}
            <div
              data-testid="cross-asset-transmission-summary"
              className="rounded-[5px] border px-3 py-2 text-[12px] leading-relaxed"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--ink-primary)'
              }}
            >
              {transmissionSummary}
            </div>

            {/* Collapsible Fail-Open 7x24 Public Newsflash */}
            {newsflashItems.length > 0 ? (
              <div
                data-testid="cross-asset-newsflash-section"
                className="overflow-hidden rounded-[5px] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <button
                  type="button"
                  data-testid="cross-asset-newsflash-toggle"
                  aria-expanded={newsflashOpen}
                  onClick={() => setNewsflashOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[11.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Newspaper size={12.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <span>
                      {t('crossAssetNewsflashToggle', { count: newsflashItems.length })}
                    </span>
                  </span>
                  {newsflashOpen ? (
                    <ChevronUp size={13} strokeWidth={1.9} />
                  ) : (
                    <ChevronDown size={13} strokeWidth={1.9} />
                  )}
                </button>

                {newsflashOpen ? (
                  <div
                    data-testid="cross-asset-newsflash-list"
                    className="divide-y"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-surface)'
                    }}
                  >
                    {newsflashItems.map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-col gap-1 px-3 py-2 text-[11.5px]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={newsflashSentimentTone(item.sentimentHint)}>
                              {item.region === 'cn' ? t('china') : t('global')}
                            </Badge>
                            <span className="font-mono" style={{ color: 'var(--ink-muted)' }}>
                              {item.source}
                            </span>
                          </div>
                          <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            {formatDate(locale, item.publishedAt)}
                          </span>
                        </div>
                        <div className="leading-snug" style={{ color: 'var(--ink-primary)' }}>
                          {privacyBlur ? t('crossAssetNewsflashHidden') : item.title}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  )
}
