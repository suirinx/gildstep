import { useEffect, useState, type ReactNode } from 'react'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  Info,
  Radio,
  RefreshCw,
  ShieldCheck
} from 'lucide-react'
import type {
  AssetClass,
  CapitalFlowSnapshot,
  CatalystOverallTone,
  CurrencyCode,
  FundamentalsSnapshotRecord,
  FundamentalsValuationBand,
  InstrumentDataQualityCard,
  Market,
  OhlcvWithIndicatorsResult,
  SymbolCatalystCategory,
  SymbolCatalystResponse,
  SymbolCatalystSentimentHint,
  SymbolCatalystStatus
} from '@shared/types/domain'
import { useTranslation } from 'react-i18next'
import { formatDate, formatNumber, type AppLocale } from '@shared/i18n/runtime'
import { useSystemText } from '../../i18n'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import {
  catalystCategoryTone,
  catalystOverallTone,
  catalystSentimentTone,
  catalystStatusTone,
  formatCapitalFlowAmount,
  formatMarketCap,
  formatMultiple,
  formatRatioPct,
  formatSignedRatioPct,
  pnlColor,
  qualityConfidenceTone,
  valuationBandTone
} from './dossierHelpers'

const NON_EXCHANGE_CATALYST_MARKETS: ReadonlySet<Market> = new Set([
  'NON_STANDARD',
  'CASH_FI',
  'CN_OTC_FUND',
  'GOLD_CN',
  'GOLD_INTL',
  'CRYPTO'
])

const NON_EXCHANGE_CATALYST_ASSET_CLASSES: ReadonlySet<AssetClass> = new Set([
  'real_estate',
  'cash',
  'bank_wealth',
  'fixed_income',
  'liability'
])

export interface DossierFundamentalsCatalystsPanelProps {
  locale: AppLocale
  resolvedSymbol: string
  resolvedMarket: Market | null
  resolvedAssetClass?: AssetClass | null
  resolvedCurrency: CurrencyCode | null
  baseCurrency: CurrencyCode
  privacyBlur: boolean
  fundamentals: FundamentalsSnapshotRecord | null
  loadingFundamentals: boolean
  onRefreshFundamentals: () => void
  dataQuality: InstrumentDataQualityCard | null
  ohlcv: OhlcvWithIndicatorsResult | null
  capitalFlow: CapitalFlowSnapshot | null
  catalysts: SymbolCatalystResponse | null
  loadingCatalysts: boolean
  askingSymbolFollowUp: boolean
  onVerifyCatalystsWithAgent: () => void
  onRefreshCatalysts: () => void
  quoteSource: (source: string) => string
  /** Optional slot rendered between Capital Flow and Live Catalysts (e.g. Strategies & Patterns card). */
  middleSlot?: ReactNode
}

export function DossierFundamentalsCatalystsPanel({
  locale,
  resolvedSymbol,
  resolvedMarket,
  resolvedAssetClass = null,
  resolvedCurrency,
  baseCurrency,
  privacyBlur,
  fundamentals,
  loadingFundamentals,
  onRefreshFundamentals,
  dataQuality,
  ohlcv,
  capitalFlow,
  catalysts,
  loadingCatalysts,
  askingSymbolFollowUp,
  onVerifyCatalystsWithAgent,
  onRefreshCatalysts,
  quoteSource,
  middleSlot
}: DossierFundamentalsCatalystsPanelProps) {
  const { t } = useTranslation('entryDialogs')
  const systemText = useSystemText()
  const [expandedOriginalIds, setExpandedOriginalIds] = useState<Record<string, boolean>>({})
  const [liveTranslations, setLiveTranslations] = useState<
    Record<
      string,
      {
        translatedTitle: string
        translatedSummary: string | null
        originalTitle: string
        originalSummary: string | null
      }
    >
  >({})

  useEffect(() => {
    setExpandedOriginalIds({})
    const bridge = window.gildstepMarket
    const items = catalysts?.items ?? []
    if (!bridge || typeof bridge.translateIntelItems !== 'function' || items.length === 0) {
      return
    }
    const needsRetranslate = items.some((it) => it.translationLocale !== locale)
    if (!needsRetranslate) return
    let cancelled = false
    void bridge
      .translateIntelItems({
        targetLocale: locale,
        items: items.slice(0, 40).map((it) => ({
          id: it.id,
          title: it.originalTitle ?? it.title,
          summary: (it.originalSummary ?? it.summary) || undefined
        }))
      })
      .then((res) => {
        if (cancelled || !res || !res.ok) return
        const next: Record<
          string,
          {
            translatedTitle: string
            translatedSummary: string | null
            originalTitle: string
            originalSummary: string | null
          }
        > = {}
        for (const row of res.data) {
          next[row.id] = {
            translatedTitle: row.translatedTitle,
            translatedSummary: row.translatedSummary,
            originalTitle: row.originalTitle,
            originalSummary: row.originalSummary
          }
        }
        setLiveTranslations(next)
      })
    return () => {
      cancelled = true
    }
  }, [catalysts?.items, locale])

  const valuationBandLabel = (band: FundamentalsValuationBand): string => {
    switch (band) {
      case 'undervalued':
        return t('dossier.fundBandUnder')
      case 'fair':
        return t('dossier.fundBandFair')
      case 'elevated':
        return t('dossier.fundBandElevated')
      case 'negative_earnings':
        return t('dossier.fundBandNeg')
      default:
        return t('dossier.fundBandNa')
    }
  }

  const qualityConfidenceLabel = (
    confidence: InstrumentDataQualityCard['overallConfidence']
  ): string => {
    switch (confidence) {
      case 'high':
        return t('dossier.qualityHigh')
      case 'medium':
        return t('dossier.qualityMedium')
      default:
        return t('dossier.qualityLow')
    }
  }

  const isNonStandardCatalystAsset = Boolean(
    (resolvedMarket && NON_EXCHANGE_CATALYST_MARKETS.has(resolvedMarket)) ||
      (resolvedAssetClass && NON_EXCHANGE_CATALYST_ASSET_CLASSES.has(resolvedAssetClass))
  )

  const catalystStatusLabel = (status: SymbolCatalystStatus, count: number): string => {
    switch (status) {
      case 'ok':
        return t('dossier.catalystsStatusOk', { count })
      case 'empty_confirmed':
        return t('dossier.catalystsStatusEmpty')
      case 'not_applicable':
        return t('dossier.catalystsStatusNotApplicable', { defaultValue: 'Not applicable' })
      case 'source_failed':
        return t('dossier.catalystsStatusFailed')
      case 'offline_cache':
        return t('dossier.catalystsStatusOffline')
    }
  }

  const catalystCategoryLabel = (category: SymbolCatalystCategory): string => {
    switch (category) {
      case 'filing':
        return t('dossier.catalystsCatFiling')
      case 'earnings':
        return t('dossier.catalystsCatEarnings')
      case 'dividend':
        return t('dossier.catalystsCatDividend')
      case 'risk_notice':
        return t('dossier.catalystsCatRisk')
      case 'news':
      default:
        return t('dossier.catalystsCatNews')
    }
  }

  const catalystSentimentLabel = (hint: SymbolCatalystSentimentHint): string => {
    switch (hint) {
      case 'positive':
        return t('dossier.catalystsSentPositive')
      case 'caution':
        return t('dossier.catalystsSentCaution')
      case 'neutral':
      default:
        return t('dossier.catalystsSentNeutral')
    }
  }

  const catalystOverallToneLabel = (tone: Exclude<CatalystOverallTone, 'unavailable'>): string => {
    switch (tone) {
      case 'positive':
        return t('dossier.catalystsTonePositive')
      case 'caution':
        return t('dossier.catalystsToneCaution')
      case 'mixed':
        return t('dossier.catalystsToneMixed')
      case 'neutral':
      default:
        return t('dossier.catalystsToneNeutral')
    }
  }

  const resolvedValuationBand: FundamentalsValuationBand =
    fundamentals?.valuationBand ?? 'unavailable'
  const fundamentalsCurrency = fundamentals?.currency ?? resolvedCurrency
  const capitalFlowCurrency: CurrencyCode =
    resolvedCurrency ??
    (capitalFlow?.market === 'CN_A' || capitalFlow?.market === 'CN_ETF' ? 'CNY' : baseCurrency)
  const effectiveCapitalFlowStatus = capitalFlow
    ? capitalFlow.status
    : resolvedMarket && resolvedMarket !== 'CN_A' && resolvedMarket !== 'CN_ETF'
      ? 'unsupported'
      : 'empty'

  return (
    <>
      {/* Valuation & Fundamentals Hairline Card */}
      <section
        data-testid="dossier-fundamentals-card"
        data-valuation-band={resolvedValuationBand}
        className="fv-panel overflow-hidden !p-0"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <BarChart3 size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('dossier.fundTitle')}
            </span>
            <Badge tone={valuationBandTone(resolvedValuationBand)}>
              {valuationBandLabel(resolvedValuationBand)}
            </Badge>
          </div>

          <button
            type="button"
            data-testid="refresh-fundamentals-btn"
            disabled={loadingFundamentals || !resolvedSymbol || !resolvedMarket}
            onClick={onRefreshFundamentals}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw
              size={12}
              strokeWidth={1.85}
              className={loadingFundamentals ? 'animate-spin' : ''}
            />
            <span>{t('dossier.fundRefresh')}</span>
          </button>
        </div>

        <div
          className="grid grid-cols-2 divide-y sm:grid-cols-5 sm:divide-x sm:divide-y-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="px-3.5 py-3">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('dossier.peTtmLabel')}
            </div>
            <div
              className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
              style={{ color: 'var(--ink-primary)' }}
            >
              {formatMultiple(locale, fundamentals?.peTtm ?? null)}
            </div>
            {fundamentals?.peDynamic !== null &&
            fundamentals?.peDynamic !== undefined &&
            Number.isFinite(fundamentals.peDynamic) ? (
              <div
                data-testid="dossier-pe-dynamic-sublabel"
                className="mt-0.5 font-mono text-[10.5px] tabular-nums whitespace-nowrap"
                style={{ color: 'var(--ink-muted)' }}
                title={`${t('dossier.peDynamicLabel')}: ${formatMultiple(
                  locale,
                  fundamentals.peDynamic
                )}`}
              >
                {t('dossier.peDynamicLabel')} {formatMultiple(locale, fundamentals.peDynamic)}
              </div>
            ) : null}
          </div>

          <div className="px-3.5 py-3">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('dossier.fundPb')}
            </div>
            <div
              className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
              style={{ color: 'var(--ink-primary)' }}
            >
              {formatMultiple(locale, fundamentals?.pbRatio ?? null)}
            </div>
          </div>

          <div className="px-3.5 py-3">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('dossier.fundYield')}
            </div>
            <div
              className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
              style={{ color: 'var(--ink-primary)' }}
            >
              {formatRatioPct(locale, fundamentals?.dividendYieldPct ?? null)}
            </div>
          </div>

          <div className="px-3.5 py-3">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('dossier.fundRoe')}
            </div>
            <div
              className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
              style={{ color: 'var(--ink-primary)' }}
            >
              {formatRatioPct(locale, fundamentals?.roePct ?? null)}
            </div>
          </div>

          <div className="col-span-2 px-3.5 py-3 sm:col-span-1">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('dossier.fundMktCap')}
            </div>
            <div
              className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
              style={{ color: 'var(--ink-primary)' }}
            >
              <MaskedValue
                forceMask={privacyBlur}
                value={formatMarketCap(
                  locale,
                  fundamentals?.totalMarketCap ?? null,
                  fundamentalsCurrency
                )}
              />
            </div>
          </div>
        </div>

        {fundamentals &&
        (fundamentals.fallbackUsed ||
          (fundamentals.fallbackChainTried && fundamentals.fallbackChainTried.length > 0) ||
          fundamentals.degradedReason) ? (
          <div
            data-testid="dossier-fundamentals-provenance"
            className="flex flex-wrap items-center gap-2 border-t px-4 py-2 text-[11px]"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--ink-secondary)'
            }}
          >
            {fundamentals.fallbackUsed ? (
              <Badge tone="warn">
                {t('dossier.provenanceFallbackUsed', {
                  source: fundamentals.source ? quoteSource(fundamentals.source) : '--'
                })}
              </Badge>
            ) : null}
            {fundamentals.fallbackChainTried && fundamentals.fallbackChainTried.length > 0 ? (
              <span className="font-mono text-[10.5px]">
                {t('dossier.provenanceChainTried', {
                  chain: fundamentals.fallbackChainTried.join(' -> ')
                })}
              </span>
            ) : null}
            {fundamentals.degradedReason ? (
              <span style={{ color: 'var(--status-warn)' }}>
                {t('dossier.provenanceDegradedNote', {
                  reason: systemText(fundamentals.degradedReason)
                })}
              </span>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Data Confidence & Quality Hairline Card */}
      {dataQuality ? (
        <section
          data-testid="dossier-data-quality-card"
          data-confidence={dataQuality.overallConfidence}
          data-split-clean={dataQuality.ohlcvSplitJumpClean ? 'true' : 'false'}
          className="fv-panel overflow-hidden !p-0"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('dossier.qualityTitle')}
              </span>
              <Badge tone={qualityConfidenceTone(dataQuality.overallConfidence)}>
                {qualityConfidenceLabel(dataQuality.overallConfidence)}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {dataQuality.ohlcvProvisionalExcluded > 0 ? (
                <span data-testid="dossier-intraday-filtered-badge" className="inline-flex">
                  <Badge tone="accent">
                    {t('dossier.qualityIntradayFiltered')} ({dataQuality.ohlcvProvisionalExcluded})
                  </Badge>
                </span>
              ) : null}
              {dataQuality.quoteAsOf ? (
                <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {formatDate(locale, dataQuality.quoteAsOf)}
                </span>
              ) : null}
            </div>
          </div>

          <div
            className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="px-3.5 py-2.5">
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.qualityConfirmedBars')}
              </div>
              <div className="mt-1 flex items-center gap-1.5">
                <span
                  className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {formatNumber(locale, dataQuality.ohlcvConfirmedCount)}
                </span>
                <Badge tone="neutral">{dataQuality.ohlcvAdjMode.toUpperCase()}</Badge>
              </div>
            </div>

            <div
              data-testid="dossier-split-continuity-indicator"
              className="flex flex-col justify-center px-3.5 py-2.5"
            >
              <Badge tone={dataQuality.ohlcvSplitJumpClean ? 'ok' : 'warn'}>
                {dataQuality.ohlcvSplitJumpClean ? (
                  <CheckCircle2 size={11.5} strokeWidth={1.9} className="shrink-0" />
                ) : (
                  <AlertTriangle size={11.5} strokeWidth={1.9} className="shrink-0" />
                )}
                <span>
                  {dataQuality.ohlcvSplitJumpClean
                    ? t('dossier.qualitySplitClean')
                    : t('dossier.qualitySplitWarn')}
                </span>
              </Badge>
            </div>

            <div className="px-3.5 py-2.5">
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.qualityFundCoverage')}
              </div>
              <div
                className="mt-1 font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                style={{ color: 'var(--ink-primary)' }}
              >
                {dataQuality.fundamentalsCoverage || '--'}
              </div>
            </div>
          </div>

          {ohlcv &&
          (ohlcv.fallbackUsed ||
            (ohlcv.fallbackChainTried && ohlcv.fallbackChainTried.length > 0)) ? (
            <div
              data-testid="dossier-ohlcv-provenance"
              className="flex flex-wrap items-center gap-2 border-t px-4 py-2 text-[11px]"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-secondary)'
              }}
            >
              {ohlcv.fallbackUsed ? (
                <Badge tone="warn">
                  {t('dossier.provenanceFallbackUsed', {
                    source: ohlcv.sourceUsed
                      ? quoteSource(ohlcv.sourceUsed)
                      : ohlcv.source
                        ? quoteSource(ohlcv.source)
                        : '--'
                  })}
                </Badge>
              ) : null}
              {ohlcv.fallbackChainTried && ohlcv.fallbackChainTried.length > 0 ? (
                <span className="font-mono text-[10.5px]">
                  {t('dossier.provenanceChainTried', {
                    chain: ohlcv.fallbackChainTried.join(' -> ')
                  })}
                </span>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Capital Flow Compact Hairline Strip */}
      {capitalFlow || resolvedMarket ? (
        <section
          data-testid="dossier-capital-flow-card"
          data-capital-flow-status={effectiveCapitalFlowStatus}
          className="fv-panel overflow-hidden !p-0"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Activity size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('dossier.capitalFlowTitle')}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {capitalFlow?.asOfDate ? (
                <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {formatDate(locale, capitalFlow.asOfDate)}
                </span>
              ) : null}
              {capitalFlow?.source ? (
                <Badge tone="neutral">
                  {t('dossier.quoteSource', {
                    source: quoteSource(capitalFlow.source)
                  })}
                </Badge>
              ) : null}
            </div>
          </div>

          {capitalFlow && capitalFlow.status === 'available' ? (
            <div
              className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="px-3.5 py-2.5">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.capitalFlowMain')}
                </div>
                <div
                  className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: pnlColor(capitalFlow.mainNetInflow) }}
                >
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={formatCapitalFlowAmount(
                      locale,
                      capitalFlow.mainNetInflow,
                      capitalFlowCurrency
                    )}
                  />
                </div>
              </div>

              <div className="px-3.5 py-2.5">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.capitalFlowSuperLarge')}
                </div>
                <div
                  className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: pnlColor(capitalFlow.superLargeNetInflow) }}
                >
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={formatCapitalFlowAmount(
                      locale,
                      capitalFlow.superLargeNetInflow,
                      capitalFlowCurrency
                    )}
                  />
                </div>
              </div>

              <div className="px-3.5 py-2.5">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.capitalFlowPct')}
                </div>
                <div
                  className="mt-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: pnlColor(capitalFlow.mainNetInflowPct) }}
                >
                  {formatSignedRatioPct(locale, capitalFlow.mainNetInflowPct)}
                </div>
              </div>
            </div>
          ) : effectiveCapitalFlowStatus === 'unsupported' ? (
            <div
              data-testid="dossier-capital-flow-unsupported"
              className="flex items-center gap-2 px-4 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-secondary)'
              }}
            >
              <Info size={13.5} strokeWidth={1.85} className="shrink-0" />
              <span>{t('dossier.capitalFlowUnsupported')}</span>
            </div>
          ) : (
            <div
              data-testid="dossier-capital-flow-unavailable"
              className="flex items-center gap-2 px-4 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-muted)'
              }}
            >
              <AlertTriangle size={13.5} strokeWidth={1.85} className="shrink-0" />
              <span>{t('dossier.capitalFlowUnavailable')}</span>
            </div>
          )}
        </section>
      ) : null}

      {middleSlot}

      {/* Live Filings & Catalysts Hairline Card */}
      {resolvedSymbol && resolvedMarket ? (
        <section
          data-testid="dossier-catalysts-card"
          data-catalyst-status={
            catalysts?.status ?? (isNonStandardCatalystAsset ? 'not_applicable' : 'loading')
          }
          className="fv-panel overflow-hidden !p-0"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Radio size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('dossier.catalystsTitle')}
              </span>
              {catalysts ? (
                <span data-testid="dossier-catalysts-status-badge">
                  <Badge
                    tone={
                      catalysts.status === 'source_failed' && isNonStandardCatalystAsset
                        ? 'neutral'
                        : catalystStatusTone(catalysts.status)
                    }
                  >
                    {catalysts.status === 'source_failed' && isNonStandardCatalystAsset
                      ? catalystStatusLabel('not_applicable', 0)
                      : catalystStatusLabel(catalysts.status, catalysts.items.length)}
                  </Badge>
                </span>
              ) : isNonStandardCatalystAsset ? (
                <span data-testid="dossier-catalysts-status-badge">
                  <Badge tone="neutral">{catalystStatusLabel('not_applicable', 0)}</Badge>
                </span>
              ) : loadingCatalysts ? (
                <Badge tone="neutral">{t('dossier.catalystsLoading')}</Badge>
              ) : null}
              {catalysts?.catalystSentimentSummary &&
              catalysts.catalystSentimentSummary.overallTone !== 'unavailable' ? (
                <span
                  data-testid="dossier-catalysts-sentiment-summary"
                  data-sentiment-tone={catalysts.catalystSentimentSummary.overallTone}
                  className="inline-flex flex-wrap items-center gap-1"
                >
                  <Badge tone={catalystOverallTone(catalysts.catalystSentimentSummary.overallTone)}>
                    {catalystOverallToneLabel(catalysts.catalystSentimentSummary.overallTone)}
                  </Badge>
                  <Badge tone="neutral">
                    <span className="font-mono tabular-nums">
                      {t('dossier.catalystsSentCounts', {
                        pos: catalysts.catalystSentimentSummary.positiveCount,
                        caution: catalysts.catalystSentimentSummary.cautionCount,
                        neutral: catalysts.catalystSentimentSummary.neutralCount
                      })}
                    </span>
                  </Badge>
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="dossier-catalysts-verify-agent-btn"
                disabled={askingSymbolFollowUp}
                onClick={onVerifyCatalystsWithAgent}
                className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
              >
                <Bot size={12} strokeWidth={1.85} />
                <span>{t('dossier.catalystsAskAgentBtn')}</span>
              </button>
              <button
                type="button"
                data-testid="dossier-catalysts-refresh-btn"
                disabled={loadingCatalysts}
                onClick={onRefreshCatalysts}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <RefreshCw
                  size={12}
                  strokeWidth={1.85}
                  className={loadingCatalysts ? 'fv-spin' : ''}
                />
                <span>{t('dossier.catalystsRefresh')}</span>
              </button>
            </div>
          </div>

          <div className="p-3.5">
            {catalysts?.status === 'not_applicable' ||
            (isNonStandardCatalystAsset &&
              (!catalysts || catalysts.status === 'source_failed' || catalysts.items.length === 0)) ? (
              <div
                data-testid="dossier-catalysts-not-applicable"
                className="flex items-start gap-2 rounded-[6px] border px-3 py-2.5 text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <Info
                  size={14}
                  strokeWidth={1.85}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--ink-muted)' }}
                />
                <span>
                  {t('dossier.catalystsNotApplicableDetail', {
                    defaultValue:
                      'Non-exchange or fixed-term asset — public exchange filings and ticker catalysts do not apply.'
                  })}
                </span>
              </div>
            ) : loadingCatalysts && !catalysts ? (
              <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.catalystsLoading')}
              </div>
            ) : !catalysts ? (
              <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.catalystsEmptyDetail')}
              </div>
            ) : catalysts.status === 'source_failed' ? (
              <div
                data-testid="dossier-catalysts-source-failed"
                className="flex items-start gap-2 rounded-[6px] border px-3 py-2.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-danger-soft)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <AlertTriangle
                  size={14}
                  strokeWidth={1.85}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-danger)' }}
                />
                <div className="space-y-1">
                  <div className="font-medium" style={{ color: 'var(--status-danger)' }}>
                    {t('dossier.catalystsStatusFailed')}
                  </div>
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    {t('dossier.catalystsFailedDetail')}
                  </div>
                  {catalysts.degradedReason ? (
                    <div className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {systemText(catalysts.degradedReason)}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : catalysts.status === 'empty_confirmed' || catalysts.items.length === 0 ? (
              <div
                data-testid="dossier-catalysts-empty-confirmed"
                className="rounded-[6px] border px-3 py-2.5 text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)'
                }}
              >
                {t('dossier.catalystsEmptyDetail')}
              </div>
            ) : (
              <div
                data-testid="dossier-catalysts-list"
                className="divide-y rounded-[6px] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {catalysts.items.map((item) => {
                  const tr = liveTranslations[item.id]
                  const displayTitle = tr?.translatedTitle ?? item.translatedTitle ?? item.title
                  const displaySummary = tr?.translatedSummary ?? item.translatedSummary ?? item.summary
                  const originalTitle = tr?.originalTitle ?? item.originalTitle ?? item.title
                  const originalSummary = tr?.originalSummary ?? item.originalSummary ?? item.summary
                  const hasOriginalDiff =
                    originalTitle.trim() !== displayTitle.trim() ||
                    Boolean(originalSummary && displaySummary && originalSummary.trim() !== displaySummary.trim())
                  const showOriginal = Boolean(expandedOriginalIds[item.id])
                  return (
                  <div
                    key={item.id}
                    data-catalyst-category={item.category}
                    className="flex flex-col gap-1 px-3.5 py-2.5 text-[12px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={catalystCategoryTone(item.category)}>
                          {catalystCategoryLabel(item.category)}
                        </Badge>
                        {item.sentimentHint ? (
                          <Badge tone={catalystSentimentTone(item.sentimentHint)}>
                            {catalystSentimentLabel(item.sentimentHint)}
                          </Badge>
                        ) : null}
                        <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                          {item.source}
                        </span>
                        {hasOriginalDiff && !privacyBlur ? (
                          <button
                            type="button"
                            data-testid={`catalyst-toggle-original-${item.id}`}
                            onClick={() =>
                              setExpandedOriginalIds((prev) => ({
                                ...prev,
                                [item.id]: !prev[item.id]
                              }))
                            }
                            className="rounded px-1.5 py-0.5 text-[10.5px] font-medium underline-offset-2 hover:underline"
                            style={{ color: 'var(--accent)' }}
                          >
                            {showOriginal
                              ? t('v1:translation.hideOriginal', { defaultValue: 'Hide original' })
                              : t('v1:translation.viewOriginal', { defaultValue: 'Original' })}
                          </button>
                        ) : null}
                      </div>
                      <span
                        className="font-mono tabular-nums"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {formatDate(locale, item.publishedAt)}
                      </span>
                    </div>
                    <div
                      className="font-medium leading-snug"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {privacyBlur ? t('dossier.catalystsPrivacyHidden') : displayTitle}
                    </div>
                    {displaySummary ? (
                      <div
                        className="line-clamp-2 text-[11.5px] leading-relaxed"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <MaskedValue forceMask={privacyBlur} value={displaySummary} />
                      </div>
                    ) : null}
                    {hasOriginalDiff && showOriginal && !privacyBlur ? (
                      <div
                        data-testid={`catalyst-original-box-${item.id}`}
                        className="mt-1 rounded-[5px] border px-2 py-1.5 text-[11px] leading-snug"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <div className="font-medium">{originalTitle}</div>
                        {originalSummary ? <div className="mt-0.5">{originalSummary}</div> : null}
                      </div>
                    ) : null}
                  </div>
                  )
                })}
              </div>
            )}

            {catalysts && catalysts.sourcesTried.length > 0 ? (
              <div
                className="mt-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                <span>
                  {t('dossier.provenanceChainTried', {
                    chain: catalysts.sourcesTried.join(' -> ')
                  })}
                </span>
                {catalysts.fetchedAt ? <span>{formatDate(locale, catalysts.fetchedAt)}</span> : null}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}
    </>
  )
}
