import type {
  CandlestickPatternEvidence,
  CatalystOverallTone,
  CurrencyCode,
  CustomStrategyEvaluation,
  DecisionSignalAction,
  DecisionSignalRecord,
  DeclarativeStrategyEvaluation,
  FundamentalsValuationBand,
  InstrumentDataQualityCard,
  InstrumentDossierData,
  LedgerEventType,
  Market,
  MultiLensConsensusState,
  OhlcvWithIndicatorsResult,
  SignalOutcomeVerdict,
  SymbolCatalystCategory,
  SymbolCatalystSentimentHint,
  SymbolCatalystStatus,
  SymbolFollowUpResult
} from '@shared/types/domain'
import { areSameInstrument } from '@shared/engine/instrumentIdentity'
import { PRICE_SCALE } from '@shared/engine/money'
import {
  formatMoney,
  formatNumber,
  formatPercent,
  formatPrice,
  type AppLocale
} from '@shared/i18n/runtime'
import type { BadgeTone } from '../common/Badge'

export type DossierTabId = 'overview' | 'kline' | 'review' | 'diff' | 'consensus' | 'pretrade'

export type OrderedStrategyItem =
  | (DeclarativeStrategyEvaluation & { isCustom: false })
  | (CustomStrategyEvaluation & { isCustom: true })

export const MARKER_META: Partial<Record<LedgerEventType, { tone: BadgeTone; dotColor: string }>> = {
  BUY: { tone: 'pnl-up', dotColor: 'var(--pnl-up)' },
  SELL: { tone: 'pnl-down', dotColor: 'var(--pnl-down)' },
  DIVIDEND: { tone: 'accent', dotColor: 'var(--accent)' },
  DRIP: { tone: 'accent', dotColor: 'var(--accent)' },
  SPLIT: { tone: 'warn', dotColor: 'var(--status-warn)' },
  OPENING_POSITION: { tone: 'neutral', dotColor: 'var(--ink-secondary)' },
  FUND_SUBSCRIBE_CONFIRM: { tone: 'pnl-up', dotColor: 'var(--pnl-up)' }
}

export const ACTION_TONES: Record<DecisionSignalAction, BadgeTone> = {
  strong_buy: 'ok',
  buy: 'accent',
  watch: 'neutral',
  reduce: 'warn',
  sell: 'danger'
}

// Seeded and historical observations can use an older ID for the same quote source.
export const SOURCE_IDS = new Map([
  ['eastmoney', 'eastmoney_push2'],
  ['sge_eastmoney', 'eastmoney_push2'],
  ['eastmoney_gold_cn', 'eastmoney_push2'],
  ['eastmoney_gold_intl', 'eastmoney_push2'],
  ['eastmoney_fund_nav', 'eastmoney_otc_nav'],
  ['eastmoney_otc_nav_history', 'eastmoney_otc_nav'],
  ['okx', 'okx_v5']
])

export function formatPriceTick(locale: AppLocale, price: number): string {
  if (!Number.isFinite(price)) return '--'
  return formatNumber(locale, price, {
    minimumFractionDigits: price >= 1 ? 2 : 0,
    maximumFractionDigits: price >= 1000 ? 2 : price >= 1 ? 4 : 6
  })
}

export function formatSignedMoney(
  locale: AppLocale,
  minor: number,
  currency: CurrencyCode
): string {
  const formatted = formatMoney(locale, Math.abs(minor), currency)
  if (minor > 0) return `+${formatted}`
  if (minor < 0) return `-${formatted}`
  return formatted
}

export function formatSignedPercent(locale: AppLocale, ratio: number): string {
  const formatted = formatPercent(locale, Math.abs(ratio))
  if (ratio > 0) return `+${formatted}`
  if (ratio < 0) return `-${formatted}`
  return formatted
}

export function formatSignedPriceDelta(
  locale: AppLocale,
  deltaScaled: number,
  currency: CurrencyCode | null
): string {
  const absScaled = Math.abs(deltaScaled)
  const formatted = currency
    ? formatPrice(locale, absScaled, currency, 2)
    : formatPriceTick(locale, absScaled / PRICE_SCALE)
  if (deltaScaled > 0) return `+${formatted}`
  if (deltaScaled < 0) return `-${formatted}`
  return formatted
}

export function pnlColor(value: number | null): string {
  if (value === null || value === 0) return 'var(--ink-muted)'
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

export function consensusTone(state: MultiLensConsensusState): BadgeTone {
  switch (state) {
    case 'unanimous_bullish':
      return 'ok'
    case 'unanimous_bearish':
      return 'danger'
    case 'mixed_disagreement':
      return 'warn'
    case 'single_lens':
      return 'accent'
    default:
      return 'neutral'
  }
}

export function verdictTone(verdict: SignalOutcomeVerdict): BadgeTone {
  if (verdict === 'hit') return 'ok'
  if (verdict === 'miss') return 'danger'
  return 'neutral'
}

export function valuationBandTone(band: FundamentalsValuationBand): BadgeTone {
  switch (band) {
    case 'undervalued':
      return 'ok'
    case 'fair':
      return 'accent'
    case 'elevated':
      return 'warn'
    case 'negative_earnings':
      return 'danger'
    default:
      return 'neutral'
  }
}

export function formatMultiple(locale: AppLocale, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '--'
  return `${formatNumber(locale, value, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}x`
}

export function formatRatioPct(locale: AppLocale, pctValue: number | null): string {
  if (pctValue === null || !Number.isFinite(pctValue)) return '--'
  return formatPercent(locale, pctValue / 100, 2)
}

export function formatMarketCap(
  locale: AppLocale,
  cap: number | null,
  currency: CurrencyCode | null
): string {
  if (cap === null || !Number.isFinite(cap) || cap <= 0) return '--'
  const prefix = currency ? `${currency} ` : ''
  if (Math.abs(cap) >= 1_000_000_000) {
    return `${prefix}${formatNumber(locale, cap, {
      notation: 'compact',
      maximumFractionDigits: 2
    })}`
  }
  return `${prefix}${formatNumber(locale, cap, { maximumFractionDigits: 0 })}`
}

export function formatCapitalFlowAmount(
  locale: AppLocale,
  amount: number | null,
  currency: CurrencyCode | null
): string {
  if (amount === null || !Number.isFinite(amount)) return '--'
  const sign = amount > 0 ? '+' : amount < 0 ? '-' : ''
  const abs = Math.abs(amount)
  const prefix = currency ? `${currency} ` : ''
  if (abs >= 1_000_000_000) {
    return `${sign}${prefix}${formatNumber(locale, abs, {
      notation: 'compact',
      maximumFractionDigits: 2
    })}`
  }
  return `${sign}${prefix}${formatNumber(locale, abs, { maximumFractionDigits: 0 })}`
}

export function formatSignedRatioPct(locale: AppLocale, pctValue: number | null): string {
  if (pctValue === null || !Number.isFinite(pctValue)) return '--'
  return formatSignedPercent(locale, pctValue / 100)
}

export function qualityConfidenceTone(
  confidence: InstrumentDataQualityCard['overallConfidence']
): BadgeTone {
  switch (confidence) {
    case 'high':
      return 'ok'
    case 'medium':
      return 'warn'
    default:
      return 'danger'
  }
}

export function patternBiasTone(bias: CandlestickPatternEvidence['bias']): BadgeTone {
  if (bias === 'bullish') return 'pnl-up'
  if (bias === 'bearish') return 'pnl-down'
  return 'neutral'
}

export function catalystStatusTone(status: SymbolCatalystStatus): BadgeTone {
  switch (status) {
    case 'ok':
      return 'ok'
    case 'empty_confirmed':
    case 'not_applicable':
      return 'neutral'
    case 'source_failed':
      return 'danger'
    case 'offline_cache':
      return 'warn'
  }
}

export function catalystCategoryTone(category: SymbolCatalystCategory): BadgeTone {
  switch (category) {
    case 'earnings':
      return 'ok'
    case 'risk_notice':
      return 'danger'
    case 'filing':
    case 'dividend':
      return 'accent'
    case 'news':
    default:
      return 'neutral'
  }
}

export function catalystSentimentTone(hint: SymbolCatalystSentimentHint): BadgeTone {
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

export function catalystOverallTone(tone: CatalystOverallTone): BadgeTone {
  switch (tone) {
    case 'positive':
      return 'ok'
    case 'caution':
      return 'danger'
    case 'mixed':
      return 'warn'
    case 'neutral':
    case 'unavailable':
    default:
      return 'neutral'
  }
}

function escapeSvgXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function truncateSvgText(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw
  return `${raw.slice(0, Math.max(1, maxChars - 1))}…`
}

export interface RedactedReportCardSvgInput {
  brandLabel?: string
  title: string
  symbol: string
  name: string
  marketLabel: string
  asOfDate: string
  privacyBlur: boolean
  valuationBandLabel: string
  peTtmLabel: string
  peTtmText: string
  pbLabel: string
  pbText: string
  yieldLabel: string
  yieldText: string
  roeLabel: string
  roeText: string
  qualityLabel: string
  qualityValue: string
  confirmedBarsLabel: string
  confirmedBarsValue: string
  strategiesTitle: string
  triggeredStrategies: Array<{ name: string; score: number }>
  patternsTitle: string
  confirmedPatterns: Array<{
    name: string
    barDate: string
    bias: CandlestickPatternEvidence['bias']
  }>
  noPatternsText: string
  consensusLabel: string
  consensusValue: string
  disclaimerText: string
  theme?: 'light' | 'dark'
}

/**
 * Builds a strictly redacted N1 editorial SVG research summary card.
 * Never accepts or renders monetary balances, account names, cost basis, quantities, or market caps.
 */
export function buildRedactedReportCardSvg(input: RedactedReportCardSvgInput): string {
  const isDark = input.theme === 'dark'
  const palette = isDark
    ? {
        bg: '#0f0f10',
        cardBg: '#1a1a1c',
        subtleBg: '#202022',
        border: '#262629',
        inkPrimary: '#f4f4f5',
        inkSecondary: '#b4b4ba',
        inkMuted: '#9898a0',
        accent: '#d4b66a',
        pillBg: '#262218',
        pillBorder: '#4c4128',
        bullBg: '#14241a',
        bullBorder: '#2c4c38',
        bullInk: '#86c09c',
        bearBg: '#2c1614',
        bearBorder: '#572922',
        bearInk: '#f08a7e',
        neuBg: '#202022',
        neuBorder: '#323236',
        neuInk: '#b4b4ba'
      }
    : {
        bg: '#f8f8f8',
        cardBg: '#fdfdfd',
        subtleBg: '#f3f3f4',
        border: '#e6e6e8',
        inkPrimary: '#121212',
        inkSecondary: '#4a4a50',
        inkMuted: '#5c5c63',
        accent: '#85681f',
        pillBg: '#f4f0e4',
        pillBorder: '#dfd3b3',
        bullBg: '#edf5ef',
        bullBorder: '#bdd8c5',
        bullInk: '#2b7a4b',
        bearBg: '#fbe9e7',
        bearBorder: '#f0c5c0',
        bearInk: '#b3261e',
        neuBg: '#f3f3f4',
        neuBorder: '#dcdce0',
        neuInk: '#4a4a50'
      }

  const displaySymbol = input.privacyBlur ? '••••' : input.symbol || '--'
  const displayName = input.privacyBlur ? '••••••' : truncateSvgText(input.name || displaySymbol, 42)
  const brand = escapeSvgXml(input.brandLabel ?? 'GILDSTEP')
  const title = escapeSvgXml(truncateSvgText(input.title, 48))
  const dateText = escapeSvgXml(input.asOfDate || '--')
  const marketText = escapeSvgXml(input.marketLabel || '--')
  const bandText = escapeSvgXml(truncateSvgText(input.valuationBandLabel, 28))

  const metrics = [
    { label: input.peTtmLabel, value: input.peTtmText },
    { label: input.pbLabel, value: input.pbText },
    { label: input.yieldLabel, value: input.yieldText },
    { label: input.roeLabel, value: input.roeText }
  ]

  const metricNodes = metrics
    .map((m, idx) => {
      const x = 44 + idx * 178
      const divider =
        idx > 0
          ? `<line x1="${x}" y1="156" x2="${x}" y2="212" stroke="${palette.border}" stroke-width="1" />`
          : ''
      return `${divider}
      <text x="${x + 14}" y="175" font-family="IBM Plex Sans, Inter, sans-serif" font-size="11" fill="${palette.inkMuted}">${escapeSvgXml(truncateSvgText(m.label, 20))}</text>
      <text x="${x + 14}" y="203" font-family="IBM Plex Mono, monospace" font-size="18" font-weight="600" fill="${palette.inkPrimary}">${escapeSvgXml(m.value)}</text>`
    })
    .join('\n')

  const topStrategies = input.triggeredStrategies.slice(0, 5)
  const strategyNodes =
    topStrategies.length > 0
      ? topStrategies
          .map((s, idx) => {
            const y = 332 + idx * 24
            const label = escapeSvgXml(truncateSvgText(s.name, 40))
            return `<rect x="44" y="${y - 14}" width="332" height="20" rx="4" fill="${palette.pillBg}" stroke="${palette.pillBorder}" stroke-width="1" />
            <text x="54" y="${y}" font-family="IBM Plex Sans, Inter, sans-serif" font-size="11.5" font-weight="500" fill="${palette.inkPrimary}">${label}</text>
            <text x="366" y="${y}" text-anchor="end" font-family="IBM Plex Mono, monospace" font-size="11.5" font-weight="600" fill="${palette.accent}">${Math.round(s.score)}</text>`
          })
          .join('\n')
      : `<text x="44" y="336" font-family="IBM Plex Sans, Inter, sans-serif" font-size="11.5" fill="${palette.inkMuted}">--</text>`

  const topPatterns = input.confirmedPatterns.slice(0, 5)
  const patternNodes =
    topPatterns.length > 0
      ? topPatterns
          .map((p, idx) => {
            const y = 332 + idx * 24
            const fill =
              p.bias === 'bullish'
                ? palette.bullBg
                : p.bias === 'bearish'
                  ? palette.bearBg
                  : palette.neuBg
            const stroke =
              p.bias === 'bullish'
                ? palette.bullBorder
                : p.bias === 'bearish'
                  ? palette.bearBorder
                  : palette.neuBorder
            const color =
              p.bias === 'bullish'
                ? palette.bullInk
                : p.bias === 'bearish'
                  ? palette.bearInk
                  : palette.neuInk
            return `<rect x="404" y="${y - 14}" width="352" height="20" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1" />
            <text x="414" y="${y}" font-family="IBM Plex Sans, Inter, sans-serif" font-size="11.5" font-weight="500" fill="${color}">${escapeSvgXml(truncateSvgText(p.name, 34))}</text>
            <text x="746" y="${y}" text-anchor="end" font-family="IBM Plex Mono, monospace" font-size="11" fill="${palette.inkMuted}">${escapeSvgXml(p.barDate)}</text>`
          })
          .join('\n')
      : `<text x="404" y="336" font-family="IBM Plex Sans, Inter, sans-serif" font-size="11.5" fill="${palette.inkMuted}">${escapeSvgXml(truncateSvgText(input.noPatternsText, 52))}</text>`

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="540" viewBox="0 0 800 540" role="img" aria-label="${title}">
  <rect x="0" y="0" width="800" height="540" fill="${palette.bg}" />
  <rect x="20" y="20" width="760" height="500" rx="10" fill="${palette.cardBg}" stroke="${palette.border}" stroke-width="1" />
  <rect x="21" y="21" width="758" height="3" fill="${palette.accent}" />

  <text x="44" y="54" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600" fill="${palette.accent}">${brand}</text>
  <text x="756" y="54" text-anchor="end" font-family="IBM Plex Mono, monospace" font-size="11" fill="${palette.inkMuted}">${dateText}</text>

  <text x="44" y="88" font-family="IBM Plex Mono, monospace" font-size="20" font-weight="700" fill="${palette.accent}">${escapeSvgXml(displaySymbol)}</text>
  <text x="170" y="88" font-family="IBM Plex Sans, Inter, sans-serif" font-size="18" font-weight="600" fill="${palette.inkPrimary}">${escapeSvgXml(displayName)}</text>
  <text x="44" y="114" font-family="IBM Plex Sans, Inter, sans-serif" font-size="12" fill="${palette.inkSecondary}">${title} · ${marketText} · ${bandText}</text>

  <rect x="44" y="144" width="712" height="78" rx="6" fill="${palette.subtleBg}" stroke="${palette.border}" stroke-width="1" />
  ${metricNodes}

  <rect x="44" y="236" width="712" height="52" rx="6" fill="${palette.cardBg}" stroke="${palette.border}" stroke-width="1" />
  <text x="58" y="256" font-family="IBM Plex Sans, Inter, sans-serif" font-size="10.5" fill="${palette.inkMuted}">${escapeSvgXml(truncateSvgText(input.qualityLabel, 28))}</text>
  <text x="58" y="276" font-family="IBM Plex Sans, Inter, sans-serif" font-size="12.5" font-weight="600" fill="${palette.inkPrimary}">${escapeSvgXml(truncateSvgText(input.qualityValue, 24))}</text>
  <line x1="280" y1="244" x2="280" y2="280" stroke="${palette.border}" stroke-width="1" />
  <text x="296" y="256" font-family="IBM Plex Sans, Inter, sans-serif" font-size="10.5" fill="${palette.inkMuted}">${escapeSvgXml(truncateSvgText(input.confirmedBarsLabel, 28))}</text>
  <text x="296" y="276" font-family="IBM Plex Mono, monospace" font-size="12.5" font-weight="600" fill="${palette.inkPrimary}">${escapeSvgXml(input.confirmedBarsValue)}</text>
  <line x1="516" y1="244" x2="516" y2="280" stroke="${palette.border}" stroke-width="1" />
  <text x="532" y="256" font-family="IBM Plex Sans, Inter, sans-serif" font-size="10.5" fill="${palette.inkMuted}">${escapeSvgXml(truncateSvgText(input.consensusLabel, 28))}</text>
  <text x="532" y="276" font-family="IBM Plex Sans, Inter, sans-serif" font-size="12.5" font-weight="600" fill="${palette.inkPrimary}">${escapeSvgXml(truncateSvgText(input.consensusValue, 26))}</text>

  <text x="44" y="310" font-family="IBM Plex Sans, Inter, sans-serif" font-size="12" font-weight="600" fill="${palette.inkPrimary}">${escapeSvgXml(truncateSvgText(input.strategiesTitle, 42))}</text>
  ${strategyNodes}

  <text x="404" y="310" font-family="IBM Plex Sans, Inter, sans-serif" font-size="12" font-weight="600" fill="${palette.inkPrimary}">${escapeSvgXml(truncateSvgText(input.patternsTitle, 42))}</text>
  ${patternNodes}

  <line x1="44" y1="472" x2="756" y2="472" stroke="${palette.border}" stroke-width="1" />
  <text x="44" y="496" font-family="IBM Plex Sans, Inter, sans-serif" font-size="10.5" fill="${palette.inkMuted}">${escapeSvgXml(truncateSvgText(input.disclaimerText, 110))}</text>
</svg>`
}

export async function exportRedactedReportCardPng(
  svgMarkup: string,
  fileName: string
): Promise<{ exported: boolean; method: 'png' | 'svg' | 'ssr_noop' }> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { exported: false, method: 'ssr_noop' }
  }

  const triggerDownload = (href: string, downloadName: string) => {
    const link = document.createElement('a')
    link.href = href
    link.download = downloadName
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 1080
    const ctx = canvas.getContext('2d')
    if (!ctx || typeof Image === 'undefined') {
      triggerDownload(svgDataUrl, fileName.replace(/\.png$/i, '.svg'))
      return { exported: true, method: 'svg' }
    }

    const loaded = await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => resolve(null)
      img.src = svgDataUrl
    })

    if (!loaded) {
      triggerDownload(svgDataUrl, fileName.replace(/\.png$/i, '.svg'))
      return { exported: true, method: 'svg' }
    }

    ctx.fillStyle = svgMarkup.includes('fill="#0f0f10"') ? '#0f0f10' : '#f8f8f8'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(loaded, 0, 0, canvas.width, canvas.height)
    const pngUrl = canvas.toDataURL('image/png')
    triggerDownload(pngUrl, fileName)
    return { exported: true, method: 'png' }
  } catch {
    return { exported: false, method: 'ssr_noop' }
  }
}

export function matchesResolvedInstrument(
  target: { symbol: string; market?: Market | null },
  resolvedSymbol: string,
  resolvedMarket: Market | null
): boolean {
  if (!resolvedSymbol) return false
  if (resolvedMarket && target.market) {
    return areSameInstrument(
      { symbol: resolvedSymbol, market: resolvedMarket },
      { symbol: target.symbol, market: target.market }
    )
  }
  if (target.market) {
    return areSameInstrument(
      { symbol: resolvedSymbol, market: target.market },
      { symbol: target.symbol, market: target.market }
    )
  }
  return target.symbol.trim().toUpperCase() === resolvedSymbol.trim().toUpperCase()
}

export async function copyFollowUpPromptToClipboard(
  promptText: string,
  clipboard?: Pick<Clipboard, 'writeText'> | null
): Promise<boolean> {
  const target =
    clipboard !== undefined
      ? clipboard
      : typeof navigator !== 'undefined'
        ? navigator.clipboard
        : null
  if (!target || typeof target.writeText !== 'function') {
    return false
  }
  try {
    await target.writeText(promptText)
    return true
  } catch {
    return false
  }
}

export function followUpEntryKey(
  entry: Pick<SymbolFollowUpResult, 'symbol' | 'answeredAt' | 'question'>
): string {
  return `${entry.symbol}|${entry.answeredAt}|${entry.question}`
}

export interface KlineSniperLevels {
  idealBuy?: number | null
  secondaryBuy?: number | null
  stopLoss?: number | null
  takeProfit?: number | null
}

function scaledToPositivePrice(scaled: number | null | undefined): number | null {
  if (typeof scaled !== 'number' || !Number.isFinite(scaled) || scaled <= 0) return null
  return scaled / PRICE_SCALE
}

function positiveFinitePrice(val: number | null | undefined): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return null
  return val
}

/**
 * Extracts deterministic AI Sniper Price Levels (idealBuy / secondaryBuy / stopLoss / takeProfit)
 * from the latest saved research report, active decision signals, watchlist target, and
 * technical buy-zone anchors. Returns null when no actionable levels exist (zero fabrication).
 */
export function extractSniperLevelsFromDossier(params: {
  dossier?: InstrumentDossierData | null
  signals?: readonly DecisionSignalRecord[] | null
  ohlcv?: OhlcvWithIndicatorsResult | null
}): KlineSniperLevels | null {
  const { dossier = null, ohlcv = null } = params
  const signals = params.signals ?? dossier?.signals ?? []
  const reports = dossier?.reports ?? []
  const snapshot = ohlcv?.snapshot ?? null

  const latestReport =
    reports.find(
      (r) =>
        (r.targetPriceScaled !== null && r.targetPriceScaled > 0) ||
        (r.stopLossPriceScaled !== null && r.stopLossPriceScaled > 0)
    ) ??
    reports[0] ??
    null

  const signalsWithLevels = signals.filter(
    (s) =>
      (s.entryPriceScaled !== null && s.entryPriceScaled > 0) ||
      (s.targetPriceScaled !== null && s.targetPriceScaled > 0) ||
      (s.stopLossPriceScaled !== null && s.stopLossPriceScaled > 0)
  )
  const primarySignal =
    signalsWithLevels.find((s) => s.status === 'active') ?? signalsWithLevels[0] ?? null

  const watchlistTarget = scaledToPositivePrice(dossier?.watchlistItem?.targetBuyPriceScaled)
  const signalEntry = scaledToPositivePrice(primarySignal?.entryPriceScaled)

  const hasSavedResearchOrWatch = Boolean(latestReport || primarySignal || watchlistTarget !== null)
  const isPullbackBuyZone =
    snapshot?.buyZoneSignal === 'trend_pullback' || snapshot?.buyZoneSignal === 'oversold_pullback'

  let idealBuy: number | null = signalEntry ?? watchlistTarget
  if (idealBuy === null && (hasSavedResearchOrWatch || isPullbackBuyZone)) {
    idealBuy =
      positiveFinitePrice(snapshot?.ma20) ??
      positiveFinitePrice(snapshot?.bollMid) ??
      null
  }

  let secondaryBuy: number | null = null
  if (idealBuy !== null) {
    const altSignalEntry = signalsWithLevels
      .map((s) => scaledToPositivePrice(s.entryPriceScaled))
      .find((p): p is number => p !== null && p < idealBuy! * 0.99)
    const lowerWatchlist =
      watchlistTarget !== null && watchlistTarget < idealBuy * 0.99 ? watchlistTarget : null
    const lowerBoll =
      positiveFinitePrice(snapshot?.bollLower) !== null && snapshot!.bollLower! < idealBuy * 0.99
        ? snapshot!.bollLower!
        : null
    const lowerSupport =
      positiveFinitePrice(snapshot?.support60d) !== null && snapshot!.support60d! < idealBuy * 0.99
        ? snapshot!.support60d!
        : null
    secondaryBuy = altSignalEntry ?? lowerWatchlist ?? lowerBoll ?? lowerSupport
  }

  const stopLoss: number | null =
    scaledToPositivePrice(latestReport?.stopLossPriceScaled) ??
    scaledToPositivePrice(primarySignal?.stopLossPriceScaled) ??
    scaledToPositivePrice(dossier?.latestReportDiff?.latestStopLossPriceScaled) ??
    (idealBuy !== null &&
    positiveFinitePrice(snapshot?.support60d) !== null &&
    snapshot!.support60d! < idealBuy * 0.985 &&
    (secondaryBuy === null || Math.abs(snapshot!.support60d! - secondaryBuy) / idealBuy > 0.01)
      ? snapshot!.support60d!
      : null)

  const takeProfit: number | null =
    scaledToPositivePrice(latestReport?.targetPriceScaled) ??
    scaledToPositivePrice(primarySignal?.targetPriceScaled) ??
    scaledToPositivePrice(dossier?.latestReportDiff?.latestTargetPriceScaled) ??
    (hasSavedResearchOrWatch &&
    positiveFinitePrice(snapshot?.resistance60d) !== null &&
    (idealBuy === null || snapshot!.resistance60d! > idealBuy * 1.02)
      ? snapshot!.resistance60d!
      : null)

  if (idealBuy === null && secondaryBuy === null && stopLoss === null && takeProfit === null) {
    return null
  }

  return {
    idealBuy,
    secondaryBuy,
    stopLoss,
    takeProfit
  }
}
