import type { AppLocale } from '../i18n/types'

export type QuoteFreshnessKind = 'manual' | 'recent' | 'prev_close' | 'last_available'

export interface FormatQuoteFreshnessInput {
  source?: string | null
  asOfIso?: string | null
  isManualOverride?: boolean
  priceType?: 'close' | 'official_nav' | 'spot' | 'manual' | null
  priceKind?: 'live' | 'recent' | 'prev_close' | 'eod' | 'last_available' | 'manual' | null
  stale?: boolean
}

export interface FormattedQuoteFreshness {
  kind: QuoteFreshnessKind
  sourceLabel: string | null
  freshnessLabel: string
  combinedLabel: string
}

/**
 * Maps known built-in quote provider identifiers to concise, user-facing source names.
 * Never displays raw/unrecognized internal IDs (returns `null` so UI renders freshness only)
 * and never uses marketing qualifiers like "free public source".
 */
export function formatCleanQuoteSourceName(
  rawSource: string | null | undefined,
  locale: AppLocale
): string | null {
  const s = (rawSource ?? '').trim().toLowerCase()
  if (!s) return null
  if (s === 'manual' || s.startsWith('manual_')) return locale === 'en' ? 'Manual' : '手动'
  if (s === 'calibration') return locale === 'en' ? 'Calibration' : '估值校准'
  if (s.includes('yahoo')) return 'Yahoo'
  if (s.includes('eastmoney') || s.startsWith('em_')) return locale === 'en' ? 'EastMoney' : '东方财富'
  if (s.includes('tencent') || s.includes('qt_gtimg')) return locale === 'en' ? 'Tencent' : '腾讯行情'
  if (s.includes('sina')) return locale === 'en' ? 'Sina' : '新浪财经'
  if (s.includes('tiantian') || s.includes('ttjj') || s.includes('fundgz')) {
    return locale === 'en' ? 'Tiantian' : '天天基金'
  }
  if (s.includes('okx')) return 'OKX'
  if (s.includes('binance')) return 'Binance'
  if (s.includes('coingecko')) return 'CoinGecko'
  if (s.includes('kraken')) return 'Kraken'
  if (s.includes('coinbase')) return 'Coinbase'
  if (s.includes('ibkr')) return 'IBKR'
  if (s.includes('schwab')) return 'Schwab'
  if (s.includes('ecb')) return 'ECB'
  if (s.includes('frankfurter')) return 'Frankfurter'
  if (s.includes('open_er') || s.includes('er-api')) return 'ER-API'
  if (s.includes('sge')) return 'SGE'
  if (s.includes('stooq')) return 'Stooq'
  if (s.includes('akshare')) return 'AkShare'
  if (s.includes('polygon')) return 'Polygon'
  if (s.includes('finnhub')) return 'Finnhub'
  if (s.includes('alphavantage')) return 'AlphaVantage'
  if (s.includes('twelvedata')) return 'TwelveData'
  // Unrecognized raw internal provider ID: omit raw ID and render freshness only
  return null
}

/**
 * Formats a concise quote source & freshness tag for Holdings, Overview, and Market rows:
 * e.g. `Yahoo · 3m ago` / `Yahoo · 3 分钟前`, `Prev close` / `上次收盘`,
 * `Last available` / `上次可用`, or `Manual` / `手动`.
 */
export function formatQuoteFreshnessLabel(
  input: FormatQuoteFreshnessInput,
  locale: AppLocale,
  nowMs: number = Date.now()
): FormattedQuoteFreshness {
  const isEn = locale === 'en'
  const rawSourceLower = (input.source ?? '').trim().toLowerCase()

  if (
    input.isManualOverride ||
    input.priceType === 'manual' ||
    input.priceKind === 'manual' ||
    rawSourceLower === 'manual' ||
    rawSourceLower.startsWith('manual_')
  ) {
    const label = isEn ? 'Manual' : '手动'
    return {
      kind: 'manual',
      sourceLabel: label,
      freshnessLabel: label,
      combinedLabel: label
    }
  }

  const sourceLabel = formatCleanQuoteSourceName(input.source, locale)
  const combine = (freshness: string): string =>
    sourceLabel ? `${sourceLabel} · ${freshness}` : freshness

  if (input.priceKind === 'last_available' || input.stale === true) {
    const freshness = isEn ? 'Last available' : '上次可用'
    return {
      kind: 'last_available',
      sourceLabel,
      freshnessLabel: freshness,
      combinedLabel: combine(freshness)
    }
  }

  if (
    input.priceType === 'close' ||
    input.priceType === 'official_nav' ||
    input.priceKind === 'prev_close' ||
    input.priceKind === 'eod'
  ) {
    const freshness = isEn ? 'Prev close' : '上次收盘'
    return {
      kind: 'prev_close',
      sourceLabel,
      freshnessLabel: freshness,
      combinedLabel: combine(freshness)
    }
  }

  const parsedMs = input.asOfIso ? Date.parse(input.asOfIso) : Number.NaN
  if (!Number.isFinite(parsedMs)) {
    const freshness = isEn ? 'Last available' : '上次可用'
    return {
      kind: 'last_available',
      sourceLabel,
      freshnessLabel: freshness,
      combinedLabel: combine(freshness)
    }
  }

  const ageMs = Math.max(0, nowMs - parsedMs)
  const ageMinutes = Math.floor(ageMs / 60_000)
  const ageHours = Math.floor(ageMs / 3_600_000)

  if (ageMinutes < 1) {
    const freshness = isEn ? 'Just now' : '刚刚'
    return {
      kind: 'recent',
      sourceLabel,
      freshnessLabel: freshness,
      combinedLabel: combine(freshness)
    }
  }
  if (ageMinutes < 60) {
    const freshness = isEn ? `${ageMinutes}m ago` : `${ageMinutes} 分钟前`
    return {
      kind: 'recent',
      sourceLabel,
      freshnessLabel: freshness,
      combinedLabel: combine(freshness)
    }
  }
  if (ageHours < 24) {
    const freshness = isEn ? `${ageHours}h ago` : `${ageHours} 小时前`
    return {
      kind: 'recent',
      sourceLabel,
      freshnessLabel: freshness,
      combinedLabel: combine(freshness)
    }
  }

  const freshness = isEn ? 'Last available' : '上次可用'
  return {
    kind: 'last_available',
    sourceLabel,
    freshnessLabel: freshness,
    combinedLabel: combine(freshness)
  }
}
