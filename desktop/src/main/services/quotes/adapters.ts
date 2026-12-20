import { getAppLocale, tShared, type AppLocale } from '../../../shared/i18n/core'
import {
  BPS_SCALE_BIGINT,
  FX_SCALE,
  mulDivHalfEven,
  parseDecimalToScaledBigInt,
  toFxMicros,
  toSafeNumber,
  toScaledPrice
} from '../../../shared/engine/money'
import type {
  AssetRecord,
  CurrencyCode,
  Market,
  PriceUnit,
  QuoteDataSourceInfo
} from '../../../shared/types/domain'
import type { QuoteSessionClient } from './sessionClient'

export type QuotePriceType = 'spot' | 'official_nav'

export type CnyFxPolicy =
  | 'cnh_preferred_with_cny_fallback'
  | 'cny_preferred_with_cnh_fallback'
  | 'onshore_cny_only'

export type FxQuoteMarket = 'CNY' | 'CNH' | 'ECB_REF' | 'MARKET'

export interface FxFetchOptions {
  cnyFxPolicy?: CnyFxPolicy
}

export interface QuoteCandidate {
  source: string
  market: Market
  originalSymbol?: string
  canonicalSymbol: string
  currency: CurrencyCode
  /**
   * Exact provider quote denomination unit (e.g. `'USD'` vs `'USDT'` for crypto).
   * Enforces strict quote-unit separation when asset metadata specifies a quote denomination (Invariant:).
   */
  quoteCurrencyRaw?: string
  priceUnit: PriceUnit
  priceType: QuotePriceType
  officialPriceScaled: number
  prevCloseScaled: number | null
  changeBps: number | null
  /** Honest provider observation timestamp; `null` when omitted by upstream (NEVER faked with fetchedAt). */
  observedAt?: string | null
  /** Market calendar trade date (`YYYY-MM-DD`) when known from provider, else `null`. */
  marketTradeDate?: string | null
  quoteAt: string
  fetchedAt: string
  navDate: string | null
}

export interface FxCandidate {
  source: string
  pair: string
  rateMicros: number
  /** Honest provider observation timestamp; `null` when omitted by upstream (NEVER faked with fetchedAt). */
  observedAt?: string | null
  fxMarket?: FxQuoteMarket
  quoteAt: string
  fetchedAt: string
}

export interface TrustedBenchmarkQuoteHint {
  eastmoneySecid?: string | null
  tencentCode?: string | null
  yahooSymbol?: string | null
  instrumentType?: 'index' | null
}

export interface QuoteAdapter {
  readonly id: string
  readonly supportedMarkets: readonly Market[]
  fetchAssetQuote: (
    asset: AssetRecord,
    client: QuoteSessionClient,
    nowMs: number,
    trustedBenchmarkHint?: TrustedBenchmarkQuoteHint
  ) => Promise<QuoteCandidate | null>
}

export interface FxAdapter {
  readonly id: string
  fetchFxRate: (
    fromCurrency: CurrencyCode,
    toCurrency: CurrencyCode,
    client: QuoteSessionClient,
    nowMs: number,
    options?: FxFetchOptions
  ) => Promise<FxCandidate | null>
}

/**
 * Transparent data source directory & attribution metadata displayed in Settings (Spec §5.1).
 */
export function getQuoteDataSources(locale: AppLocale = getAppLocale()): readonly QuoteDataSourceInfo[] {
  return [
    {
      id: 'eastmoney_push2',
      name: tShared(locale, 'market:eastmoneyName'),
      markets: tShared(locale, 'market:eastmoneyMarkets'),
      updateCadence: tShared(locale, 'market:eastmoneyCadence'),
      attribution: tShared(locale, 'market:eastmoneyAttribution'),
      url: 'https://quote.eastmoney.com'
    },
    {
      id: 'tencent_qt',
      name: tShared(locale, 'market:tencentName'),
      markets: tShared(locale, 'market:tencentMarkets'),
      updateCadence: tShared(locale, 'market:tencentCadence'),
      attribution: tShared(locale, 'market:tencentAttribution'),
      url: 'https://gu.qq.com'
    },
    {
      id: 'eastmoney_otc_nav',
      name: tShared(locale, 'market:navName'),
      markets: tShared(locale, 'market:navMarkets'),
      updateCadence: tShared(locale, 'market:navCadence'),
      attribution: tShared(locale, 'market:navAttribution'),
      url: 'https://fund.eastmoney.com'
    },
    {
      id: 'yahoo_v8',
      name: 'Yahoo Finance v8',
      markets: tShared(locale, 'market:yahooMarkets'),
      updateCadence: tShared(locale, 'market:yahooCadence'),
      attribution: tShared(locale, 'market:yahooAttribution'),
      url: 'https://finance.yahoo.com'
    },
    {
      id: 'okx_v5',
      name: 'OKX Public Market Ticker',
      markets: tShared(locale, 'market:okxMarkets'),
      updateCadence: tShared(locale, 'market:cryptoCadence'),
      attribution: tShared(locale, 'market:okxAttribution'),
      url: 'https://www.okx.com'
    },
    {
      id: 'binance_public',
      name: 'Binance Public Market Data',
      markets: tShared(locale, 'market:binanceMarkets'),
      updateCadence: tShared(locale, 'market:cryptoCadence'),
      attribution: tShared(locale, 'market:binanceAttribution'),
      url: 'https://www.binance.com'
    },
    {
      id: 'coingecko',
      name: 'CoinGecko Simple Price API',
      markets: tShared(locale, 'market:coingeckoMarkets'),
      updateCadence: tShared(locale, 'market:coingeckoCadence'),
      attribution: 'Powered by CoinGecko API.',
      url: 'https://www.coingecko.com'
    },
    {
      id: 'frankfurter',
      name: 'Frankfurter (European Central Bank)',
      markets: tShared(locale, 'market:frankfurterMarkets'),
      updateCadence: tShared(locale, 'market:frankfurterCadence'),
      attribution: tShared(locale, 'market:frankfurterAttribution'),
      url: 'https://www.frankfurter.app'
    },
    {
      id: 'exchangerate_api',
      name: 'ExchangeRate-API Open Access',
      markets: tShared(locale, 'market:exchangeRateMarkets'),
      updateCadence: tShared(locale, 'market:exchangeRateCadence'),
      attribution: 'Rates By ExchangeRate-API (https://www.exchangerate-api.com).',
      url: 'https://www.exchangerate-api.com'
    }
  ]
}

// Preserve the original, deterministic catalog for consumers that need source metadata.
export const QUOTE_DATA_SOURCES = getQuoteDataSources('zh-CN')

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const FUTURES_SYMBOL_RE =
  /=F$|^COMEX|^GC\d|^SI\d|^AU\d{4}$|^M?AU\(?T\+D\)?$|^M?AUTD$|^AG\(?T\+D\)?$|^AGTD$/i

const COINGECKO_ID_MAP: Readonly<Record<string, string>> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  BNB: 'binancecoin',
  XRP: 'ripple',
  USDT: 'tether',
  USDC: 'usd-coin',
  DOGE: 'dogecoin',
  ADA: 'cardano',
  TON: 'the-open-network',
  SUI: 'sui',
  AVAX: 'avalanche-2',
  LINK: 'chainlink',
  DOT: 'polkadot',
  LTC: 'litecoin'
}

export function canonicalizeSymbol(symbol: string, market: Market): string {
  const trimmed = symbol.trim().toUpperCase()
  switch (market) {
    case 'CN_A':
    case 'CN_ETF': {
      // Strip exchange prefix ONLY when delimited (SH./SH:) or directly preceding a 6-digit CN code
      const stripped = trimmed
        .replace(/^(SH|SZ|BJ)[.:](?=\d{6}$)/, '')
        .replace(/^(SH|SZ|BJ)(?=\d{6}$)/, '')
        .replace(/\.(SH|SZ|SS|BJ)$/, '')
      return stripped
    }
    case 'CN_OTC_FUND': {
      const digits = trimmed.replace(/\D/g, '')
      return digits.length === 6 ? digits : trimmed
    }
    case 'HK': {
      const stripped = trimmed
        .replace(/^HK[.:](?=\d+$)/, '')
        .replace(/^HK(?=\d+$)/, '')
        .replace(/\.HK$/, '')
      return /^\d+$/.test(stripped) ? stripped.padStart(5, '0') : stripped
    }
    case 'US':
      // Invariant: Strip ONLY explicit delimited market prefixes (US. / US:) — NEVER strip "US" from tickers like USO/USB/USD!
      return trimmed
        .replace(/^US[.:]/, '')
        .replace(/\.(US|OQ|N|AM|P|K)$/, '')
    case 'JP': {
      if (trimmed.startsWith('^')) return trimmed
      return trimmed
        .replace(/^(?:JP|TYO)[.:]/, '')
        .replace(/\.T$/, '')
    }
    case 'KR': {
      if (trimmed.startsWith('^')) return trimmed
      const stripped = trimmed
        .replace(/^(?:KR|KRX)[.:]/, '')
        .replace(/\.(?:KR|KRX)$/, '')
      const suffixMatch = /^(\d{1,6})\.(KS|KQ)$/.exec(stripped)
      if (suffixMatch) {
        return `${suffixMatch[1].padStart(6, '0')}.${suffixMatch[2]}`
      }
      if (/^\d{1,6}$/.test(stripped)) {
        return stripped.padStart(6, '0')
      }
      return stripped
    }
    case 'GOLD_CN': {
      const compact = trimmed.replace(/^SGE[_.:-]/, '').replace(/\s+/g, '')
      if (compact === 'AU9999' || compact === 'AU99.99') return 'AU99.99'
      if (compact === 'AU9995' || compact === 'AU99.95') return 'AU99.95'
      return compact
    }
    case 'GOLD_INTL': {
      const compact = trimmed.replace(/=X$/, '').replace(/[/\-_]/g, '')
      if (compact === 'XAU' || compact === 'XAUUSD') return 'XAU'
      return compact
    }
    case 'CRYPTO':
      return trimmed
        .replace(/[-/_](USDT|USDC|USD)$/, '')
        .trim()
    default:
      return trimmed
  }
}

function readAssetExpectedCryptoQuoteUnit(asset: AssetRecord): 'USD' | 'USDT' | null {
  const upperSym = asset.symbol.trim().toUpperCase()
  if (/[-/_]USDT$/.test(upperSym)) return 'USDT'
  if (/[-/_]USD$/.test(upperSym)) return 'USD'
  if (asset.metadataJson) {
    try {
      const parsed = JSON.parse(asset.metadataJson) as Record<string, unknown>
      const raw =
        typeof parsed.quoteUnit === 'string'
          ? parsed.quoteUnit
          : typeof parsed.quoteCurrency === 'string'
            ? parsed.quoteCurrency
            : null
      if (raw) {
        const u = raw.trim().toUpperCase()
        if (u === 'USD' || u === 'USDT') return u
      }
    } catch {
      // ignore invalid metadataJson
    }
  }
  return null
}

export type QuoteCompatibilityResult =
  | { ok: true }
  | { ok: false; reason: string }

/**
 * Strict 5-tuple quote compatibility verifier (Spec §5.1):
 * Verifies `(market, canonical_symbol, currency, price_unit, price_type)` before accepting ANY quote!
 * Guarantees domestic Shanghai Gold Au99.99 (CNY/gram) can NEVER accept USD/oz XAU or COMEX futures,
 * and OTC mutual funds ONLY accept official confirmed NAV + navDate.
 */
function extractExplicitCnExchange(symbol: string): 'sh' | 'sz' | 'bj' | null {
  const upper = symbol.trim().toUpperCase()
  if (/^SH[.:]?\d{6}$/.test(upper) || /\.(SH|SS)$/.test(upper)) return 'sh'
  if (/^SZ[.:]?\d{6}$/.test(upper) || /\.SZ$/.test(upper)) return 'sz'
  if (/^BJ[.:]?\d{6}$/.test(upper) || /\.BJ$/.test(upper)) return 'bj'
  return null
}

function extractExplicitMarketPrefix(symbol: string): 'sh' | 'sz' | 'bj' | 'hk' | 'us' | null {
  const cn = extractExplicitCnExchange(symbol)
  if (cn) return cn
  const upper = symbol.trim().toUpperCase()
  // Require explicit delimiter (`HK:` / `HK.`), digit-prefixed HK code (`HK00700`), or `.HK` suffix
  // so US tickers starting with HK (e.g. `HKD.N`) are never misclassified as HK stocks.
  if (/^HK[.:]/.test(upper) || /^HK\d+$/.test(upper) || /\.HK$/.test(upper)) return 'hk'
  if (/^US[.:]/.test(upper) || /\.(US|OQ|N|AM|P|K)$/.test(upper)) return 'us'
  return null
}

const TENCENT_MARKET_CODE_TO_PREFIX: Readonly<Record<string, 'sh' | 'sz' | 'bj' | 'hk' | 'us'>> = {
  '1': 'sh',
  '51': 'sz',
  '62': 'bj',
  '100': 'hk',
  '200': 'us'
}

function isTencentBodyPrefixConsistent(
  querySymbol: string,
  marketField: string | undefined,
  codeField: string
): boolean {
  const expectedPrefix = querySymbol.slice(0, 2).toLowerCase()
  const bodyPrefix = extractExplicitMarketPrefix(codeField)
  if (bodyPrefix && bodyPrefix !== expectedPrefix) return false
  const marketCode = (marketField ?? '').trim()
  const mappedPrefix = TENCENT_MARKET_CODE_TO_PREFIX[marketCode]
  if (mappedPrefix && mappedPrefix !== expectedPrefix) return false
  return true
}

export function validateQuoteCompatibility(
  asset: AssetRecord,
  candidate: QuoteCandidate,
  locale: AppLocale = getAppLocale()
): QuoteCompatibilityResult {
  if (!Number.isSafeInteger(candidate.officialPriceScaled) || candidate.officialPriceScaled <= 0) {
    return { ok: false, reason: tShared(locale, 'market:invalidPrice') }
  }

  if (candidate.market !== asset.market) {
    return {
      ok: false,
      reason: tShared(locale, 'market:marketMismatch', { expected: asset.market, actual: candidate.market })
    }
  }

  // Before stripping exchange prefixes, reject conflicting explicit CN exchange markers (e.g. SZ000922 vs SH000922).
  if (asset.market === 'CN_A' || asset.market === 'CN_ETF') {
    const expectedEx = extractExplicitCnExchange(asset.symbol)
    const actualEx = extractExplicitCnExchange(candidate.canonicalSymbol)
    if (expectedEx && actualEx && expectedEx !== actualEx) {
      return {
        ok: false,
        reason: tShared(locale, 'market:symbolMismatch', {
          expected: `${expectedEx.toUpperCase()}${canonicalizeSymbol(asset.symbol, asset.market)}`,
          actual: candidate.canonicalSymbol
        })
      }
    }
  }

  const expectedSymbol = canonicalizeSymbol(asset.symbol, asset.market)
  const actualSymbol = canonicalizeSymbol(candidate.canonicalSymbol, candidate.market)
  const normalizeSymbolForCompat = (sym: string): string => {
    if (
      asset.market === 'KR' &&
      !sym.startsWith('^') &&
      !/\.(KS|KQ)$/.test(sym) &&
      /^[A-Z0-9]{4,6}$/.test(sym)
    ) {
      return `${sym}.KS`
    }
    return sym
  }
  if (normalizeSymbolForCompat(expectedSymbol) !== normalizeSymbolForCompat(actualSymbol)) {
    return {
      ok: false,
      reason: tShared(locale, 'market:symbolMismatch', { expected: expectedSymbol, actual: actualSymbol })
    }
  }

  if (candidate.currency !== asset.currency) {
    return {
      ok: false,
      reason: tShared(locale, 'market:currencyMismatch', { expected: asset.currency, actual: candidate.currency })
    }
  }

  if (candidate.priceUnit !== asset.priceUnit) {
    return {
      ok: false,
      reason: tShared(locale, 'market:unitMismatch', { expected: asset.priceUnit, actual: candidate.priceUnit })
    }
  }

  if (asset.market === 'CN_OTC_FUND') {
    if (candidate.priceType !== 'official_nav') {
      return {
        ok: false,
        reason: tShared(locale, 'market:officialNav')
      }
    }
    if (candidate.priceUnit !== 'unit_nav') {
      return { ok: false, reason: tShared(locale, 'market:requireUnitNav') }
    }
    if (!candidate.navDate || !ISO_DATE_RE.test(candidate.navDate)) {
      return { ok: false, reason: tShared(locale, 'market:requireNavDate') }
    }
  }

  if (asset.market === 'GOLD_CN') {
    if (candidate.currency !== 'CNY' || candidate.priceUnit !== 'gram') {
      return {
        ok: false,
        reason: tShared(locale, 'market:domesticGoldUnit', { currency: candidate.currency, unit: candidate.priceUnit })
      }
    }
    if (candidate.canonicalSymbol.toUpperCase().includes('XAU') || FUTURES_SYMBOL_RE.test(actualSymbol)) {
      return {
        ok: false,
        reason: tShared(locale, 'market:domesticGoldSymbol', { symbol: candidate.canonicalSymbol })
      }
    }
  }

  if (asset.market === 'GOLD_INTL') {
    if (candidate.currency !== 'USD' || candidate.priceUnit !== 'oz') {
      return {
        ok: false,
        reason: tShared(locale, 'market:worldGoldUnit', { currency: candidate.currency, unit: candidate.priceUnit })
      }
    }
    if (FUTURES_SYMBOL_RE.test(actualSymbol)) {
      return {
        ok: false,
        reason: tShared(locale, 'market:worldGoldSymbol', { symbol: candidate.canonicalSymbol })
      }
    }
  }

  if (asset.market === 'CRYPTO') {
    const rawQuote = candidate.quoteCurrencyRaw?.toUpperCase()
    if (rawQuote && rawQuote !== 'USD' && rawQuote !== 'USDT') {
      return {
        ok: false,
        reason: tShared(locale, 'market:cryptoUnit', { actual: rawQuote })
      }
    }
    // Invariant: If asset explicitly declares USD vs USDT quote denomination (via symbol suffix like BTC-USD / BTC-USDT or metadataJson.quoteUnit), enforce exact match!
    const expectedQuoteUnit = readAssetExpectedCryptoQuoteUnit(asset)
    if (expectedQuoteUnit && rawQuote && rawQuote !== expectedQuoteUnit) {
      return {
        ok: false,
        reason: tShared(locale, 'market:cryptoMismatch', { expected: expectedQuoteUnit, actual: rawQuote })
      }
    }
  }

  return { ok: true }
}

function computeChangeBps(priceScaled: number, prevCloseScaled: number | null): number | null {
  if (prevCloseScaled === null || prevCloseScaled <= 0) return null
  const bps = mulDivHalfEven(
    BigInt(priceScaled) - BigInt(prevCloseScaled),
    BPS_SCALE_BIGINT,
    BigInt(prevCloseScaled)
  )
  return toSafeNumber(bps, 'changeBps')
}

function parsePositivePriceScaled(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  if (typeof raw === 'number' && (!Number.isFinite(raw) || raw <= 0)) return null
  try {
    const scaled = toScaledPrice(raw)
    return scaled > 0 ? scaled : null
  } catch {
    return null
  }
}

function parsePositiveFxMicros(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  if (typeof raw === 'number' && (!Number.isFinite(raw) || raw <= 0)) return null
  try {
    const micros = toFxMicros(raw)
    return micros > 0 ? micros : null
  } catch {
    return null
  }
}

function parseEastMoneyEpochSeconds(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1_000_000_000) {
    return new Date(raw * 1000).toISOString()
  }
  return null
}

function parseTencentCompactTimestamp(raw: string | undefined): string | null {
  if (!raw) return null
  const compact = raw.trim().replace(/[-:\s/]/g, '')
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(compact)
  if (!m) return null
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`
}

function extractTradeDateFromObserved(observedAt: string | null): string | null {
  if (!observedAt || observedAt === 'unknown') return null
  const prefix = observedAt.slice(0, 10)
  return ISO_DATE_RE.test(prefix) ? prefix : null
}

export function resolveCnExchange(symbol: string): 'sh' | 'sz' | 'bj' {
  const upper = symbol.trim().toUpperCase()
  if (upper.startsWith('SH') || upper.endsWith('.SH') || upper.endsWith('.SS')) return 'sh'
  if (upper.startsWith('SZ') || upper.endsWith('.SZ')) return 'sz'
  if (upper.startsWith('BJ') || upper.endsWith('.BJ')) return 'bj'
  const code = canonicalizeSymbol(symbol, 'CN_A')
  // Beijing Stock Exchange (43xxxx, 83xxxx, 87xxxx, 88xxxx, 920xxx) MUST precede /^[569]/ (SH B-shares are 900xxx).
  if (/^(?:4|8|92)/.test(code)) return 'bj'
  if (/^[569]/.test(code)) return 'sh'
  return 'sz'
}

export function resolveEastMoneyCnSecid(symbol: string): string {
  const code = canonicalizeSymbol(symbol, 'CN_A')
  const ex = resolveCnExchange(symbol)
  return ex === 'sh' ? `1.${code}` : `0.${code}`
}

/**
 * Redline 7: Unconfirmed China OTC mutual fund subscriptions MUST remain `pending_nav`
 * until official confirmed NAV for `subscribeBusinessDate` (or later) is published.
 */
export function evaluateOtcFundPendingStatus(
  subscribeBusinessDate: string,
  latestOfficialNavDate: string | null
): 'confirmed' | 'pending_nav' {
  if (!latestOfficialNavDate || !ISO_DATE_RE.test(latestOfficialNavDate)) {
    return 'pending_nav'
  }
  if (!ISO_DATE_RE.test(subscribeBusinessDate)) {
    return 'pending_nav'
  }
  return latestOfficialNavDate >= subscribeBusinessDate ? 'confirmed' : 'pending_nav'
}

/**
 * Redline 8: Point-in-time historical valuation selector enforcing ZERO look-ahead bias.
 * Strictly excludes any quote/NAV observation whose `firstAvailableAt` is later than the
 * valuation cutoff timestamp or whose market trade date is later than `targetValuationDate`.
 */
export function selectPointInTimeQuote<
  T extends {
    tradeDate?: string | null
    marketTradeDate?: string | null
    firstAvailableAt: string
  }
>(
  observations: readonly T[],
  targetValuationDate: string,
  valuationCutoffIso = `${targetValuationDate}T23:59:59.999Z`
): T | null {
  const cutoffMs = Date.parse(valuationCutoffIso)
  if (!Number.isFinite(cutoffMs)) return null
  let best: T | null = null
  let bestDate = ''
  let bestAvailableMs = -Infinity

  for (const obs of observations) {
    const availMs = Date.parse(obs.firstAvailableAt)
    if (!Number.isFinite(availMs) || availMs > cutoffMs) {
      continue
    }
    const obsDate = obs.tradeDate ?? obs.marketTradeDate ?? ''
    if (obsDate && obsDate > targetValuationDate) {
      continue
    }
    if (
      best === null ||
      obsDate > bestDate ||
      (obsDate === bestDate && availMs >= bestAvailableMs)
    ) {
      best = obs
      bestDate = obsDate
      bestAvailableMs = availMs
    }
  }
  return best
}

interface NormalizedBenchmarkHint {
  eastmoneySecid: string | null
  tencentCode: string | null
  yahooSymbol: string | null
  instrumentType: 'index' | null
}

function normalizeBenchmarkHint(hint?: TrustedBenchmarkQuoteHint): NormalizedBenchmarkHint {
  // NEVER read index/provider routing overrides from untrusted AssetRecord.metadataJson or AssetRecord.id.
  // Only honor explicit main-process-provided TrustedBenchmarkQuoteHint passed by refreshBenchmarks.
  if (!hint) {
    return { eastmoneySecid: null, tencentCode: null, yahooSymbol: null, instrumentType: null }
  }
  return {
    eastmoneySecid:
      typeof hint.eastmoneySecid === 'string' && hint.eastmoneySecid.trim().length > 0
        ? hint.eastmoneySecid.trim()
        : null,
    tencentCode:
      typeof hint.tencentCode === 'string' && hint.tencentCode.trim().length > 0
        ? hint.tencentCode.trim()
        : null,
    yahooSymbol:
      typeof hint.yahooSymbol === 'string' && hint.yahooSymbol.trim().length > 0
        ? hint.yahooSymbol.trim()
        : null,
    instrumentType: hint.instrumentType === 'index' ? 'index' : null
  }
}

// ---------------------------------------------------------------------------
// 1. CN A-Share & CN ETF Adapters (EastMoney push2 -> Tencent qt)
// ---------------------------------------------------------------------------

export const eastmoneyCnAdapter: QuoteAdapter = {
  id: 'eastmoney_push2',
  supportedMarkets: ['CN_A', 'CN_ETF'],
  async fetchAssetQuote(asset, client, nowMs, trustedBenchmarkHint) {
    const fetchedAt = new Date(nowMs).toISOString()
    const meta = normalizeBenchmarkHint(trustedBenchmarkHint)
    // Fail closed for index benchmarks without an explicit EastMoney secid so index codes never resolve to stocks.
    if (meta.instrumentType === 'index' && !meta.eastmoneySecid) return null
    const expectedEx: 'sh' | 'sz' | 'bj' = meta.eastmoneySecid
      ? meta.eastmoneySecid.startsWith('1.')
        ? 'sh'
        : 'sz'
      : resolveCnExchange(asset.symbol)
    const secid = meta.eastmoneySecid ?? resolveEastMoneyCnSecid(asset.symbol)
    const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f57,f58,f60,f86&fltt=2&invt=2`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{ data?: Record<string, unknown> | null }>()
    const data = body?.data
    if (!data) return null

    const priceScaled = parsePositivePriceScaled(data.f43)
    if (priceScaled === null) return null
    const prevCloseScaled = parsePositivePriceScaled(data.f60)
    // Invariant: Require provider-returned instrument code (never echo requested symbol if omitted!)
    const returnedCode = typeof data.f57 === 'string' ? data.f57.trim() : ''
    if (returnedCode.length === 0) return null
    const returnedEx = extractExplicitCnExchange(returnedCode)
    if (returnedEx && returnedEx !== expectedEx) {
      return null
    }

    const observedAt = parseEastMoneyEpochSeconds(data.f86)
    return {
      source: 'eastmoney_push2',
      market: asset.market,
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedCode,
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

export const tencentCnAdapter: QuoteAdapter = {
  id: 'tencent_qt',
  supportedMarkets: ['CN_A', 'CN_ETF'],
  async fetchAssetQuote(asset, client, nowMs, trustedBenchmarkHint) {
    const fetchedAt = new Date(nowMs).toISOString()
    const meta = normalizeBenchmarkHint(trustedBenchmarkHint)
    // Fail closed for index benchmarks without an explicit Tencent index code (prevents e.g. 000922 -> sz000922 collision).
    if (meta.instrumentType === 'index' && !meta.tencentCode) return null
    const code = canonicalizeSymbol(asset.symbol, asset.market)
    const querySymbol = meta.tencentCode ?? `${resolveCnExchange(asset.symbol)}${code}`
    const url = `https://qt.gtimg.cn/q=${encodeURIComponent(querySymbol)}`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const raw = res.text('gb18030')
    const match = /v_([A-Za-z0-9_.]+)="([^"]+)"/.exec(raw)
    if (!match) return null
    if (match[1].toLowerCase() !== querySymbol.toLowerCase()) return null
    const fields = match[2].split('~')
    if (fields.length < 5) return null

    const priceScaled = parsePositivePriceScaled(fields[3])
    if (priceScaled === null) return null
    const prevCloseScaled = parsePositivePriceScaled(fields[4])
    const returnedCode = fields[2] ? fields[2].trim() : ''
    if (returnedCode.length === 0) return null
    if (!isTencentBodyPrefixConsistent(querySymbol, fields[0], returnedCode)) return null

    const observedAt = parseTencentCompactTimestamp(fields[30])
    return {
      source: 'tencent_qt',
      market: asset.market,
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedCode,
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

// ---------------------------------------------------------------------------
// 2. China OTC Mutual Fund Adapters — Official Confirmed NAV ONLY!
// ---------------------------------------------------------------------------

export const eastmoneyOtcFundOfficialAdapter: QuoteAdapter = {
  id: 'eastmoney_otc_nav',
  supportedMarkets: ['CN_OTC_FUND'],
  async fetchAssetQuote(asset, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const code = canonicalizeSymbol(asset.symbol, 'CN_OTC_FUND')
    if (!/^\d{6}$/.test(code)) return null

    const url = `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${encodeURIComponent(code)}&pageIndex=1&pageSize=2`
    const res = await client.fetch(url, {
      headers: {
        Referer: 'https://fund.eastmoney.com/'
      }
    })
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{
      ErrCode?: number
      Data?: {
        LSJZList?: Array<{
          FSRQ?: string
          DWJZ?: string
          JZZZL?: string
        }>
      }
    }>()

    const list = body?.Data?.LSJZList
    if (!Array.isArray(list) || list.length === 0) return null

    const latest = list[0]
    const navDate = typeof latest.FSRQ === 'string' ? latest.FSRQ.trim() : ''
    if (!ISO_DATE_RE.test(navDate)) return null

    const navScaled = parsePositivePriceScaled(latest.DWJZ)
    if (navScaled === null) return null

    const prevNavScaled = list.length > 1 ? parsePositivePriceScaled(list[1]?.DWJZ) : null
    let changeBps = computeChangeBps(navScaled, prevNavScaled)
    if (changeBps === null && typeof latest.JZZZL === 'string' && latest.JZZZL.trim() !== '') {
      const pctScaled = parsePositiveOrSignedPctToBps(latest.JZZZL)
      if (pctScaled !== null) changeBps = pctScaled
    }

    const observedAt = `${navDate}T15:00:00+08:00`
    return {
      source: 'eastmoney_otc_nav',
      market: 'CN_OTC_FUND',
      originalSymbol: asset.symbol,
      canonicalSymbol: code,
      currency: 'CNY',
      priceUnit: 'unit_nav',
      priceType: 'official_nav',
      officialPriceScaled: navScaled,
      prevCloseScaled: prevNavScaled,
      changeBps,
      observedAt,
      marketTradeDate: navDate,
      quoteAt: observedAt,
      fetchedAt,
      navDate
    }
  }
}

export const eastmoneyOtcFundHistoryFallbackAdapter: QuoteAdapter = {
  id: 'eastmoney_otc_nav_history',
  supportedMarkets: ['CN_OTC_FUND'],
  async fetchAssetQuote(asset, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const code = canonicalizeSymbol(asset.symbol, 'CN_OTC_FUND')
    if (!/^\d{6}$/.test(code)) return null

    // Official historical confirmed NAV trend (NOT intraday estimation)
    const url = `https://fund.eastmoney.com/pingzhongdata/${encodeURIComponent(code)}.js`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const script = res.text('utf-8')
    const match = /Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/.exec(script)
    if (!match) return null

    let series: Array<{ x?: number; y?: number }>
    try {
      series = JSON.parse(match[1]) as Array<{ x?: number; y?: number }>
    } catch {
      return null
    }

    if (!Array.isArray(series) || series.length === 0) return null
    const latest = series[series.length - 1]
    if (typeof latest.x !== 'number' || !Number.isFinite(latest.x)) return null
    const navScaled = parsePositivePriceScaled(latest.y)
    if (navScaled === null) return null

    // Format Asia/Shanghai YYYY-MM-DD from epoch ms (+08:00)
    const shanghaiDate = new Date(latest.x + 8 * 3600_000).toISOString().slice(0, 10)
    if (!ISO_DATE_RE.test(shanghaiDate)) return null

    const prev = series.length > 1 ? series[series.length - 2] : null
    const prevNavScaled = prev ? parsePositivePriceScaled(prev.y) : null

    const observedAt = `${shanghaiDate}T15:00:00+08:00`
    return {
      source: 'eastmoney_otc_nav_history',
      market: 'CN_OTC_FUND',
      originalSymbol: asset.symbol,
      canonicalSymbol: code,
      currency: 'CNY',
      priceUnit: 'unit_nav',
      priceType: 'official_nav',
      officialPriceScaled: navScaled,
      prevCloseScaled: prevNavScaled,
      changeBps: computeChangeBps(navScaled, prevNavScaled),
      observedAt,
      marketTradeDate: shanghaiDate,
      quoteAt: observedAt,
      fetchedAt,
      navDate: shanghaiDate
    }
  }
}

function parsePositiveOrSignedPctToBps(raw: string | number): number | null {
  try {
    const scaled = parseDecimalToScaledBigInt(raw, 2)
    return toSafeNumber(scaled, 'changeBps')
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// 3. HK & US Stocks / ETFs (EastMoney -> Tencent -> Yahoo v8)
// ---------------------------------------------------------------------------

export const eastmoneyHkUsAdapter: QuoteAdapter = {
  id: 'eastmoney_push2',
  supportedMarkets: ['HK', 'US'],
  async fetchAssetQuote(asset, client, nowMs, trustedBenchmarkHint) {
    const fetchedAt = new Date(nowMs).toISOString()
    const canonical = canonicalizeSymbol(asset.symbol, asset.market)
    const expectedCurrency: CurrencyCode = asset.market === 'HK' ? 'HKD' : 'USD'

    const meta = normalizeBenchmarkHint(trustedBenchmarkHint)
    if (meta.instrumentType === 'index' && !meta.eastmoneySecid) return null
    const explicitSecid = meta.eastmoneySecid
    const secids =
      explicitSecid !== null
        ? [explicitSecid]
        : asset.market === 'HK'
          ? [`116.${canonical}`]
          : [`105.${canonical}`, `106.${canonical}`, `107.${canonical}`]

    for (const secid of secids) {
      const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f57,f58,f60,f86&fltt=2&invt=2`
      const res = await client.fetch(url)
      if (res.status < 200 || res.status >= 300) continue

      const body = res.json<{ data?: Record<string, unknown> | null }>()
      const data = body?.data
      if (!data) continue

      const priceScaled = parsePositivePriceScaled(data.f43)
      if (priceScaled === null) continue
      const prevCloseScaled = parsePositivePriceScaled(data.f60)
      const returnedCode = typeof data.f57 === 'string' ? data.f57.trim() : ''
      if (returnedCode.length === 0) continue

      const observedAt = parseEastMoneyEpochSeconds(data.f86)
      return {
        source: 'eastmoney_push2',
        market: asset.market,
        originalSymbol: asset.symbol,
        canonicalSymbol: returnedCode,
        currency: expectedCurrency,
        priceUnit: 'share',
        priceType: 'spot',
        officialPriceScaled: priceScaled,
        prevCloseScaled,
        changeBps: computeChangeBps(priceScaled, prevCloseScaled),
        observedAt,
        marketTradeDate: extractTradeDateFromObserved(observedAt),
        quoteAt: observedAt ?? 'unknown',
        fetchedAt,
        navDate: null
      }
    }

    return null
  }
}

export const tencentHkUsAdapter: QuoteAdapter = {
  id: 'tencent_qt',
  supportedMarkets: ['HK', 'US'],
  async fetchAssetQuote(asset, client, nowMs, trustedBenchmarkHint) {
    const fetchedAt = new Date(nowMs).toISOString()
    const meta = normalizeBenchmarkHint(trustedBenchmarkHint)
    if (meta.instrumentType === 'index' && !meta.tencentCode) return null
    const canonical = canonicalizeSymbol(asset.symbol, asset.market)
    const prefix = asset.market === 'HK' ? 'hk' : 'us'
    const querySymbol = meta.tencentCode ?? `${prefix}${canonical}`
    const expectedCurrency: CurrencyCode = asset.market === 'HK' ? 'HKD' : 'USD'

    const url = `https://qt.gtimg.cn/q=${encodeURIComponent(querySymbol)}`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const raw = res.text('gb18030')
    const match = /v_([A-Za-z0-9_.]+)="([^"]+)"/.exec(raw)
    if (!match) return null
    if (match[1].toLowerCase() !== querySymbol.toLowerCase()) return null
    const fields = match[2].split('~')
    if (fields.length < 5) return null

    const priceScaled = parsePositivePriceScaled(fields[3])
    if (priceScaled === null) return null
    const prevCloseScaled = parsePositivePriceScaled(fields[4])
    const rawReturnedCode = fields[2] ? fields[2].trim() : ''
    if (rawReturnedCode.length === 0) return null
    if (!isTencentBodyPrefixConsistent(querySymbol, fields[0], rawReturnedCode)) return null
    const returnedCode = rawReturnedCode.replace(/\.(OQ|N|AM|P|K)$/i, '')

    const observedAt = parseTencentCompactTimestamp(fields[30])
    return {
      source: 'tencent_qt',
      market: asset.market,
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedCode,
      currency: expectedCurrency,
      priceUnit: 'share',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

export interface YahooChartResultLike {
  meta?: {
    symbol?: string
    currency?: string
    instrumentType?: string
    regularMarketPrice?: number
    regularMarketPreviousClose?: number
    previousClose?: number
    chartPreviousClose?: number
    regularMarketTime?: number
    gmtoffset?: number
  }
  timestamp?: Array<number | null>
  indicators?: {
    quote?: Array<{
      close?: Array<number | null>
    }>
  }
}

function yahooEpochSecondsToDateKey(epochSeconds: number, gmtOffsetSec: number): string {
  return new Date((epochSeconds + gmtOffsetSec) * 1000).toISOString().slice(0, 10)
}

/**
 * Extracts the true single-session previous close from a Yahoo v8 chart (`range=5d&interval=1d`) result.
 * Priority:
 *   1. `meta.regularMarketPreviousClose`
 *   2. Last valid positive close in `indicators.quote[0].close` strictly prior to the latest trading session
 *   3. `meta.previousClose`
 * Strictly REFUSES to fall back to multi-day `meta.chartPreviousClose` (which is ~5 trading days old).
 */
export function resolveYahooPreviousCloseScaled(
  result: YahooChartResultLike | undefined
): number | null {
  const meta = result?.meta
  if (!meta) return null

  const explicitRegPrev = parsePositivePriceScaled(meta.regularMarketPreviousClose)
  if (explicitRegPrev !== null) return explicitRegPrev

  const rawTimestamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const rawCloses = Array.isArray(result.indicators?.quote?.[0]?.close)
    ? result.indicators!.quote![0].close!
    : []
  const maxLen = Math.max(rawTimestamps.length, rawCloses.length)
  const pairedBars: Array<{ timestamp: number | null; closeScaled: number }> = []
  for (let i = 0; i < maxLen; i += 1) {
    const closeScaled = parsePositivePriceScaled(rawCloses[i])
    if (closeScaled === null) continue
    const tsRaw = rawTimestamps[i]
    const timestamp =
      typeof tsRaw === 'number' && Number.isFinite(tsRaw) && tsRaw > 1_000_000_000 ? tsRaw : null
    pairedBars.push({ timestamp, closeScaled })
  }

  if (pairedBars.length > 0) {
    const barsWithTs = pairedBars.filter((bar) => bar.timestamp !== null)
    if (barsWithTs.length > 0) {
      const gmtOffsetSec =
        typeof meta.gmtoffset === 'number' && Number.isFinite(meta.gmtoffset) ? meta.gmtoffset : 0
      const latestBarTs = barsWithTs[barsWithTs.length - 1].timestamp!
      let latestSessionDate = yahooEpochSecondsToDateKey(latestBarTs, gmtOffsetSec)
      if (
        typeof meta.regularMarketTime === 'number' &&
        Number.isFinite(meta.regularMarketTime) &&
        meta.regularMarketTime > 1_000_000_000
      ) {
        const marketDate = yahooEpochSecondsToDateKey(meta.regularMarketTime, gmtOffsetSec)
        if (marketDate > latestSessionDate) {
          latestSessionDate = marketDate
        }
      }
      for (let i = pairedBars.length - 1; i >= 0; i -= 1) {
        const bar = pairedBars[i]
        if (bar.timestamp === null) continue
        const barDate = yahooEpochSecondsToDateKey(bar.timestamp, gmtOffsetSec)
        if (barDate < latestSessionDate) {
          return bar.closeScaled
        }
      }
    } else if (pairedBars.length >= 2) {
      return pairedBars[pairedBars.length - 2].closeScaled
    }
  }

  const fallbackPrev = parsePositivePriceScaled(meta.previousClose)
  if (fallbackPrev !== null) return fallbackPrev

  return null
}

export const yahooHkUsAdapter: QuoteAdapter = {
  id: 'yahoo_v8',
  supportedMarkets: ['HK', 'US', 'JP', 'KR'],
  async fetchAssetQuote(asset, client, nowMs, trustedBenchmarkHint) {
    const fetchedAt = new Date(nowMs).toISOString()
    const assetMeta = normalizeBenchmarkHint(trustedBenchmarkHint)
    const isIndex = assetMeta.instrumentType === 'index'
    const canonical = canonicalizeSymbol(asset.symbol, asset.market)
    const expectedCurrency: CurrencyCode | null =
      asset.market === 'HK'
        ? 'HKD'
        : asset.market === 'US'
          ? 'USD'
          : asset.market === 'JP'
            ? 'JPY'
            : asset.market === 'KR'
              ? 'KRW'
              : null
    if (!expectedCurrency) return null

    let yahooSymbol: string
    if (isIndex) {
      // Fail closed for ANY unmapped index benchmark (including unmapped `^...` symbols) so we only
      // query explicitly audited Yahoo index symbols.
      if (!assetMeta.yahooSymbol) return null
      yahooSymbol = assetMeta.yahooSymbol
    } else {
      if (canonical.startsWith('^')) return null
      if (asset.market === 'HK') {
        yahooSymbol = `${canonical.replace(/^0+/, '').padStart(4, '0')}.HK`
      } else if (asset.market === 'JP') {
        yahooSymbol = `${canonical}.T`
      } else if (asset.market === 'KR') {
        yahooSymbol = /\.(KS|KQ)$/i.test(canonical) ? canonical : `${canonical}.KS`
      } else {
        yahooSymbol = canonical.replace(/\./g, '-')
      }
    }

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=5d&interval=1d`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{
      chart?: {
        result?: Array<YahooChartResultLike>
      }
    }>()

    const result = body?.chart?.result?.[0]
    const meta = result?.meta
    if (!result || !meta) return null
    const yahooInstrumentType = (meta.instrumentType ?? '').toUpperCase()
    if (yahooInstrumentType === 'FUTURE') return null
    if (isIndex && yahooInstrumentType !== 'INDEX') return null
    if (!isIndex && yahooInstrumentType === 'INDEX') return null

    const currencyRaw = typeof meta.currency === 'string' ? meta.currency.toUpperCase() : ''
    if (currencyRaw !== expectedCurrency) return null

    const priceScaled = parsePositivePriceScaled(meta.regularMarketPrice)
    if (priceScaled === null) return null
    const prevCloseScaled = resolveYahooPreviousCloseScaled(result)

    // Invariant: Use actual Yahoo returned meta.symbol when present; for mapped indices require exact
    // match to the mapped Yahoo symbol (rejecting e.g. `^HSI.HK` when `^HSI` was requested).
    const rawMetaSymbol = typeof meta.symbol === 'string' ? meta.symbol.trim().toUpperCase() : ''
    if (rawMetaSymbol.length === 0) return null
    if (isIndex && rawMetaSymbol !== yahooSymbol.trim().toUpperCase()) return null
    const returnedSymbol =
      !isIndex && asset.market === 'US' && rawMetaSymbol === canonical.replace(/\./g, '-')
        ? canonical
        : rawMetaSymbol

    const observedAt = parseEastMoneyEpochSeconds(meta.regularMarketTime)
    return {
      source: 'yahoo_v8',
      market: asset.market,
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedSymbol,
      currency: expectedCurrency,
      priceUnit: 'share',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Gold Adapters — STRICT Domestic CNY/gram vs International USD/oz Separation
// ---------------------------------------------------------------------------

export const eastmoneyGoldCnAdapter: QuoteAdapter = {
  id: 'eastmoney_gold_cn',
  supportedMarkets: ['GOLD_CN'],
  async fetchAssetQuote(asset, client, nowMs, trustedBenchmarkHint) {
    const fetchedAt = new Date(nowMs).toISOString()
    const canonical = canonicalizeSymbol(asset.symbol, 'GOLD_CN')
    const meta = normalizeBenchmarkHint(trustedBenchmarkHint)
    if (meta.instrumentType === 'index' && !meta.eastmoneySecid) return null
    const explicitSecid = meta.eastmoneySecid

    let secid: string | null = explicitSecid
    if (!secid) {
      if (canonical === 'AU99.99') secid = '118.AU9999'
      else if (canonical === 'AU99.95') secid = '118.AU9995'
      else if (/^AU\d{2}\.\d{2}$/.test(canonical)) secid = `118.${canonical.replace('.', '')}`
    }
    if (!secid) return null

    const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f57,f58,f60,f86&fltt=2&invt=2`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{ data?: Record<string, unknown> | null }>()
    const data = body?.data
    if (!data) return null

    const priceScaled = parsePositivePriceScaled(data.f43)
    if (priceScaled === null) return null
    const prevCloseScaled = parsePositivePriceScaled(data.f60)

    // Invariant: Verify ACTUAL provider-returned gold contract code (f57) — NEVER echo requested canonical!
    const returnedCode = typeof data.f57 === 'string' ? data.f57.trim() : ''
    if (returnedCode.length === 0) return null

    const observedAt = parseEastMoneyEpochSeconds(data.f86)
    return {
      source: 'eastmoney_gold_cn',
      market: 'GOLD_CN',
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedCode,
      currency: 'CNY',
      priceUnit: 'gram',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

export const eastmoneyGoldIntlAdapter: QuoteAdapter = {
  id: 'eastmoney_gold_intl',
  supportedMarkets: ['GOLD_INTL'],
  async fetchAssetQuote(asset, client, nowMs, trustedBenchmarkHint) {
    const fetchedAt = new Date(nowMs).toISOString()
    const canonical = canonicalizeSymbol(asset.symbol, 'GOLD_INTL')
    if (canonical !== 'XAU') return null

    const secid = normalizeBenchmarkHint(trustedBenchmarkHint).eastmoneySecid ?? '122.XAU'
    const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f57,f58,f60,f86&fltt=2&invt=2`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{ data?: Record<string, unknown> | null }>()
    const data = body?.data
    if (!data) return null

    const priceScaled = parsePositivePriceScaled(data.f43)
    if (priceScaled === null) return null
    const prevCloseScaled = parsePositivePriceScaled(data.f60)

    // Invariant: Verify ACTUAL provider-returned symbol (f57) — NEVER hardcode 'XAU'!
    const returnedCode = typeof data.f57 === 'string' ? data.f57.trim() : ''
    if (returnedCode.length === 0) return null

    const observedAt = parseEastMoneyEpochSeconds(data.f86)
    return {
      source: 'eastmoney_gold_intl',
      market: 'GOLD_INTL',
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedCode,
      currency: 'USD',
      priceUnit: 'oz',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

export const yahooGoldIntlAdapter: QuoteAdapter = {
  id: 'yahoo_v8',
  supportedMarkets: ['GOLD_INTL'],
  async fetchAssetQuote(asset, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const canonical = canonicalizeSymbol(asset.symbol, 'GOLD_INTL')
    if (canonical !== 'XAU') return null

    // Strictly London Spot XAUUSD=X (NEVER COMEX futures GC=F)
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/XAUUSD%3DX?range=5d&interval=1d'
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{
      chart?: {
        result?: Array<YahooChartResultLike>
      }
    }>()

    const result = body?.chart?.result?.[0]
    const meta = result?.meta
    if (!result || !meta) return null
    if ((meta.currency ?? '').toUpperCase() !== 'USD') return null
    if ((meta.instrumentType ?? '').toUpperCase() === 'FUTURE') return null

    // Invariant: Verify ACTUAL returned Yahoo symbol (must be spot XAUUSD=X, never GC=F or XAGUSD=X!)
    const returnedSymbol = typeof meta.symbol === 'string' ? meta.symbol.trim() : ''
    if (returnedSymbol.length === 0) return null

    const priceScaled = parsePositivePriceScaled(meta.regularMarketPrice)
    if (priceScaled === null) return null
    const prevCloseScaled = resolveYahooPreviousCloseScaled(result)

    const observedAt = parseEastMoneyEpochSeconds(meta.regularMarketTime)
    return {
      source: 'yahoo_v8',
      market: 'GOLD_INTL',
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedSymbol,
      currency: 'USD',
      priceUnit: 'oz',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Crypto 7x24 Adapters (OKX v5 -> Binance -> CoinGecko)
// ---------------------------------------------------------------------------

export const okxCryptoAdapter: QuoteAdapter = {
  id: 'okx_v5',
  supportedMarkets: ['CRYPTO'],
  async fetchAssetQuote(asset, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const coin = canonicalizeSymbol(asset.symbol, 'CRYPTO')
    const expectedQuoteUnit = readAssetExpectedCryptoQuoteUnit(asset) ?? 'USDT'
    const instId = `${coin}-${expectedQuoteUnit}`

    const url = `https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{
      code?: string
      data?: Array<{
        instId?: string
        last?: string
        open24h?: string
        ts?: string
      }>
    }>()

    const row = body?.data?.[0]
    if (!row || typeof row.instId !== 'string') return null

    // Invariant: Parse ACTUAL provider-returned base & quote from instId — NEVER echo requested `coin`!
    const parts = row.instId.trim().toUpperCase().split('-')
    if (parts.length !== 2 || parts[0].length === 0) return null
    const [returnedBase, returnedQuote] = parts
    if (returnedQuote !== 'USDT' && returnedQuote !== 'USD') return null

    const priceScaled = parsePositivePriceScaled(row.last)
    if (priceScaled === null) return null
    const prevCloseScaled = parsePositivePriceScaled(row.open24h)
    const tsNum = row.ts ? Number.parseInt(row.ts, 10) : NaN
    const observedAt =
      Number.isFinite(tsNum) && tsNum > 1_000_000_000_000
        ? new Date(tsNum).toISOString()
        : null

    return {
      source: 'okx_v5',
      market: 'CRYPTO',
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedBase,
      currency: 'USD',
      quoteCurrencyRaw: returnedQuote,
      priceUnit: 'coin',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

export const binanceCryptoAdapter: QuoteAdapter = {
  id: 'binance_public',
  supportedMarkets: ['CRYPTO'],
  async fetchAssetQuote(asset, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const coin = canonicalizeSymbol(asset.symbol, 'CRYPTO')
    const expectedQuoteUnit = readAssetExpectedCryptoQuoteUnit(asset)
    // Binance public spot ticker is USDT-quoted; skip when asset strictly demands USD fiat quote
    if (expectedQuoteUnit === 'USD') return null
    const pair = `${coin}USDT`

    const url = `https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${encodeURIComponent(pair)}`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{
      symbol?: string
      lastPrice?: string
      prevClosePrice?: string
      closeTime?: number
    }>()

    if (typeof body?.symbol !== 'string') return null
    const returnedPair = body.symbol.trim().toUpperCase()
    let returnedBase = ''
    let returnedQuote = ''
    if (returnedPair.endsWith('USDT') && returnedPair.length > 4) {
      returnedBase = returnedPair.slice(0, -4)
      returnedQuote = 'USDT'
    } else if (returnedPair.endsWith('USD') && returnedPair.length > 3) {
      returnedBase = returnedPair.slice(0, -3)
      returnedQuote = 'USD'
    } else {
      return null
    }

    const priceScaled = parsePositivePriceScaled(body.lastPrice)
    if (priceScaled === null) return null
    const prevCloseScaled = parsePositivePriceScaled(body.prevClosePrice)
    const observedAt =
      typeof body.closeTime === 'number' && body.closeTime > 1_000_000_000_000
        ? new Date(body.closeTime).toISOString()
        : null

    return {
      source: 'binance_public',
      market: 'CRYPTO',
      originalSymbol: asset.symbol,
      canonicalSymbol: returnedBase,
      currency: 'USD',
      quoteCurrencyRaw: returnedQuote,
      priceUnit: 'coin',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled,
      changeBps: computeChangeBps(priceScaled, prevCloseScaled),
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

export const coingeckoCryptoAdapter: QuoteAdapter = {
  id: 'coingecko',
  supportedMarkets: ['CRYPTO'],
  async fetchAssetQuote(asset, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const coin = canonicalizeSymbol(asset.symbol, 'CRYPTO')
    const geckoId = COINGECKO_ID_MAP[coin]
    if (!geckoId) return null

    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(geckoId)}&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true`
    const res = await client.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<Record<string, { usd?: number; usd_24h_change?: number; last_updated_at?: number }>>()
    if (!body || !Object.prototype.hasOwnProperty.call(body, geckoId)) return null
    const entry = body[geckoId]
    if (!entry) return null

    const priceScaled = parsePositivePriceScaled(entry.usd)
    if (priceScaled === null) return null

    const changeBps =
      typeof entry.usd_24h_change === 'number' && Number.isFinite(entry.usd_24h_change)
        ? parsePositiveOrSignedPctToBps(entry.usd_24h_change)
        : null

    const observedAt = parseEastMoneyEpochSeconds(entry.last_updated_at)
    return {
      source: 'coingecko',
      market: 'CRYPTO',
      originalSymbol: asset.symbol,
      canonicalSymbol: coin,
      currency: 'USD',
      quoteCurrencyRaw: 'USD',
      priceUnit: 'coin',
      priceType: 'spot',
      officialPriceScaled: priceScaled,
      prevCloseScaled: null,
      changeBps,
      observedAt,
      marketTradeDate: extractTradeDateFromObserved(observedAt),
      quoteAt: observedAt ?? 'unknown',
      fetchedAt,
      navDate: null
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Multi-Currency FX Adapters (EastMoney FX -> Frankfurter -> ExchangeRate-API)
// ---------------------------------------------------------------------------

export const FX_FETCH_TIMEOUT_MS = 3_500

interface EastMoneyFxCandidate {
  secid: string
  expectedCodes: readonly string[]
  /** Explicit CNY vs CNH market isolation tag (Redline 4). */
  fxMarket: 'CNY' | 'CNH' | 'MARKET'
  /** Quote unit divisor (e.g. EastMoney `133.JPYCNH` / `120.JPYCNYC` are quoted per 100 JPY). */
  divisor?: number
  /** When true, EastMoney quotes the inverse pair (e.g. `120.CNYKRWC` for `KRW/CNY`). */
  invert?: boolean
}

const EASTMONEY_FX_CANDIDATES: Readonly<Record<string, readonly EastMoneyFxCandidate[]>> = {
  'USD/CNY': [
    { secid: '133.USDCNH', expectedCodes: ['USDCNH', 'USDCNY'], fxMarket: 'CNH' },
    { secid: '120.USDCNYC', expectedCodes: ['USDCNYC', 'USDCNY'], fxMarket: 'CNY' },
    { secid: '119.USDCNY', expectedCodes: ['USDCNY'], fxMarket: 'CNY' }
  ],
  'HKD/CNY': [
    { secid: '133.HKDCNH', expectedCodes: ['HKDCNH', 'HKDCNY'], fxMarket: 'CNH' },
    { secid: '120.HKDCNYC', expectedCodes: ['HKDCNYC', 'HKDCNY'], fxMarket: 'CNY' },
    { secid: '119.HKDCNY', expectedCodes: ['HKDCNY'], fxMarket: 'CNY' }
  ],
  'EUR/CNY': [
    { secid: '133.EURCNH', expectedCodes: ['EURCNH', 'EURCNY'], fxMarket: 'CNH' },
    { secid: '120.EURCNYC', expectedCodes: ['EURCNYC', 'EURCNY'], fxMarket: 'CNY' },
    { secid: '119.EURCNY', expectedCodes: ['EURCNY'], fxMarket: 'CNY' }
  ],
  'JPY/CNY': [
    { secid: '133.JPYCNH', expectedCodes: ['JPYCNH', 'JPYCNY'], fxMarket: 'CNH', divisor: 100 },
    { secid: '120.JPYCNYC', expectedCodes: ['JPYCNYC', 'JPYCNY'], fxMarket: 'CNY', divisor: 100 },
    { secid: '119.JPYCNY', expectedCodes: ['JPYCNY'], fxMarket: 'CNY', divisor: 1 }
  ],
  'GBP/CNY': [
    { secid: '133.GBPCNH', expectedCodes: ['GBPCNH', 'GBPCNY'], fxMarket: 'CNH' },
    { secid: '120.GBPCNYC', expectedCodes: ['GBPCNYC', 'GBPCNY'], fxMarket: 'CNY' },
    { secid: '119.GBPCNY', expectedCodes: ['GBPCNY'], fxMarket: 'CNY' }
  ],
  'SGD/CNY': [
    { secid: '133.SGDCNH', expectedCodes: ['SGDCNH', 'SGDCNY'], fxMarket: 'CNH' },
    { secid: '120.SGDCNYC', expectedCodes: ['SGDCNYC', 'SGDCNY'], fxMarket: 'CNY' },
    { secid: '119.SGDCNY', expectedCodes: ['SGDCNY'], fxMarket: 'CNY' }
  ],
  'KRW/CNY': [{ secid: '120.CNYKRWC', expectedCodes: ['CNYKRWC', 'CNYKRW'], fxMarket: 'CNY', invert: true }],
  'CNY/USD': [{ secid: '133.CNHUSD', expectedCodes: ['CNHUSD', 'CNYUSD'], fxMarket: 'CNH' }],
  'CNY/HKD': [{ secid: '133.CNHHKD', expectedCodes: ['CNHHKD', 'CNYHKD'], fxMarket: 'CNH' }],
  'CNY/EUR': [{ secid: '133.CNHEUR', expectedCodes: ['CNHEUR', 'CNYEUR'], fxMarket: 'CNH' }],
  'CNY/GBP': [{ secid: '133.CNHGBP', expectedCodes: ['CNHGBP', 'CNYGBP'], fxMarket: 'CNH' }],
  'CNY/JPY': [{ secid: '133.CNHJPY', expectedCodes: ['CNHJPY', 'CNYJPY'], fxMarket: 'CNH' }],
  'CNY/SGD': [{ secid: '133.CNHSGD', expectedCodes: ['CNHSGD', 'CNYSGD'], fxMarket: 'CNH' }],
  'CNY/KRW': [{ secid: '120.CNYKRWC', expectedCodes: ['CNYKRWC', 'CNYKRW'], fxMarket: 'CNY' }],
  'USD/HKD': [{ secid: '119.USDHKD', expectedCodes: ['USDHKD'], fxMarket: 'MARKET' }],
  'EUR/USD': [{ secid: '119.EURUSD', expectedCodes: ['EURUSD'], fxMarket: 'MARKET' }],
  'GBP/USD': [{ secid: '119.GBPUSD', expectedCodes: ['GBPUSD'], fxMarket: 'MARKET' }],
  'USD/JPY': [{ secid: '119.USDJPY', expectedCodes: ['USDJPY'], fxMarket: 'MARKET' }],
  'USD/SGD': [{ secid: '119.USDSGD', expectedCodes: ['USDSGD'], fxMarket: 'MARKET' }],
  'USD/KRW': [{ secid: '119.USDKRW', expectedCodes: ['USDKRW'], fxMarket: 'MARKET' }]
}

function selectEastMoneyFxCandidates(
  candidates: readonly EastMoneyFxCandidate[],
  cnyFxPolicy: CnyFxPolicy = 'cnh_preferred_with_cny_fallback'
): EastMoneyFxCandidate[] {
  if (cnyFxPolicy === 'onshore_cny_only') {
    return candidates.filter((c) => c.fxMarket !== 'CNH')
  }
  if (cnyFxPolicy === 'cny_preferred_with_cnh_fallback') {
    const onshore = candidates.filter((c) => c.fxMarket !== 'CNH')
    const offshore = candidates.filter((c) => c.fxMarket === 'CNH')
    return [...onshore, ...offshore]
  }
  return [...candidates]
}

function parseEastMoneyFxMicros(
  raw: unknown,
  divisor = 1,
  invert = false
): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  if (typeof raw === 'number' && (!Number.isFinite(raw) || raw <= 0)) return null
  try {
    if (!invert && divisor === 1) {
      return parsePositiveFxMicros(raw)
    }
    if (!invert && divisor > 1) {
      const scaled8 = parseDecimalToScaledBigInt(raw, 8)
      if (scaled8 <= 0n) return null
      const micros = mulDivHalfEven(scaled8, 1n, BigInt(divisor) * 100n)
      if (micros <= 0n) return null
      return toSafeNumber(micros, 'fxMicros')
    }
    const rawMicros = parsePositiveFxMicros(raw)
    if (rawMicros === null) return null
    const inverted = mulDivHalfEven(
      BigInt(FX_SCALE) * BigInt(FX_SCALE) * BigInt(divisor),
      1n,
      BigInt(rawMicros)
    )
    if (inverted <= 0n) return null
    return toSafeNumber(inverted, 'fxMicros')
  } catch {
    return null
  }
}

export const eastmoneyFxAdapter: FxAdapter = {
  id: 'eastmoney_push2',
  async fetchFxRate(fromCurrency, toCurrency, client, nowMs, options) {
    const fetchedAt = new Date(nowMs).toISOString()
    const pair = `${fromCurrency}/${toCurrency}`
    if (fromCurrency === toCurrency) {
      return {
        source: 'identity',
        pair,
        rateMicros: FX_SCALE,
        observedAt: fetchedAt,
        fxMarket: 'MARKET',
        quoteAt: fetchedAt,
        fetchedAt
      }
    }

    const rawCandidates = EASTMONEY_FX_CANDIDATES[pair]
    if (!rawCandidates || rawCandidates.length === 0) return null
    const candidates = selectEastMoneyFxCandidates(rawCandidates, options?.cnyFxPolicy)
    if (candidates.length === 0) return null

    for (const candidate of candidates) {
      const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(candidate.secid)}&fields=f43,f57,f86&fltt=2&invt=2`
      const res = await client.fetch(url, { timeoutMs: FX_FETCH_TIMEOUT_MS })
      if (res.status >= 500) return null
      if (res.status < 200 || res.status >= 300) continue

      const body = res.json<{ data?: Record<string, unknown> | null }>()
      const data = body?.data
      if (!data) continue

      // Hardening: Strictly validate returned pair code (`f57`) matches an expected code for this candidate
      const returnedCode =
        typeof data.f57 === 'string' ? data.f57.trim().toUpperCase().replace(/[^A-Z]/g, '') : ''
      if (!candidate.expectedCodes.includes(returnedCode)) {
        continue
      }

      const rateMicros = parseEastMoneyFxMicros(
        data.f43,
        candidate.divisor ?? 1,
        candidate.invert ?? false
      )
      if (rateMicros === null) continue

      // Redline 6: Guard against unnormalized JPY/100 quotes slipping through a divisor=1 endpoint (> 0.5 CNY per 1 JPY)
      if (fromCurrency === 'JPY' && toCurrency === 'CNY' && (candidate.divisor ?? 1) === 1 && rateMicros > 500_000) {
        continue
      }

      const observedAt = parseEastMoneyEpochSeconds(data.f86)
      return {
        source: 'eastmoney_push2',
        pair,
        rateMicros,
        observedAt,
        fxMarket: candidate.fxMarket,
        quoteAt: observedAt ?? 'unknown',
        fetchedAt
      }
    }

    return null
  }
}

export const frankfurterFxAdapter: FxAdapter = {
  id: 'frankfurter',
  async fetchFxRate(fromCurrency, toCurrency, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const pair = `${fromCurrency}/${toCurrency}`
    if (fromCurrency === toCurrency) {
      return {
        source: 'identity',
        pair,
        rateMicros: FX_SCALE,
        observedAt: fetchedAt,
        fxMarket: 'MARKET',
        quoteAt: fetchedAt,
        fetchedAt
      }
    }

    const url = `https://api.frankfurter.app/latest?from=${encodeURIComponent(fromCurrency)}&to=${encodeURIComponent(toCurrency)}`
    const res = await client.fetch(url, { timeoutMs: FX_FETCH_TIMEOUT_MS })
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{ base?: string; date?: string; rates?: Record<string, number> }>()
    // Hardening: Strictly validate returned base currency matches requested `fromCurrency`
    const returnedBase = typeof body?.base === 'string' ? body.base.trim().toUpperCase() : ''
    if (returnedBase !== fromCurrency) {
      return null
    }
    if (!body?.rates || !Object.prototype.hasOwnProperty.call(body.rates, toCurrency)) {
      return null
    }
    const rateMicros = parsePositiveFxMicros(body.rates[toCurrency])
    if (rateMicros === null) return null

    const observedAt =
      typeof body.date === 'string' && ISO_DATE_RE.test(body.date)
        ? `${body.date}T16:00:00Z`
        : null

    return {
      source: 'frankfurter',
      pair,
      rateMicros,
      observedAt,
      fxMarket: 'ECB_REF',
      quoteAt: observedAt ?? 'unknown',
      fetchedAt
    }
  }
}

export const exchangeRateApiFxAdapter: FxAdapter = {
  id: 'exchangerate_api',
  async fetchFxRate(fromCurrency, toCurrency, client, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString()
    const pair = `${fromCurrency}/${toCurrency}`
    if (fromCurrency === toCurrency) {
      return {
        source: 'identity',
        pair,
        rateMicros: FX_SCALE,
        observedAt: fetchedAt,
        fxMarket: 'MARKET',
        quoteAt: fetchedAt,
        fetchedAt
      }
    }

    const url = `https://open.er-api.com/v6/latest/${encodeURIComponent(fromCurrency)}`
    const res = await client.fetch(url, { timeoutMs: FX_FETCH_TIMEOUT_MS })
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{
      result?: string
      base_code?: string
      time_last_update_unix?: number
      rates?: Record<string, number>
    }>()
    if (body?.result !== 'success') return null

    // Hardening: Strictly validate returned `base_code` matches requested `fromCurrency`
    const returnedBase =
      typeof body.base_code === 'string' ? body.base_code.trim().toUpperCase() : ''
    if (returnedBase !== fromCurrency) {
      return null
    }
    if (!body.rates || !Object.prototype.hasOwnProperty.call(body.rates, toCurrency)) {
      return null
    }

    const rateMicros = parsePositiveFxMicros(body.rates[toCurrency])
    if (rateMicros === null) return null

    const observedAt = parseEastMoneyEpochSeconds(body.time_last_update_unix)
    return {
      source: 'exchangerate_api',
      pair,
      rateMicros,
      observedAt,
      fxMarket: 'MARKET',
      quoteAt: observedAt ?? 'unknown',
      fetchedAt
    }
  }
}

/**
 * Default China-direct-first ordered adapter chain (Spec §5.1).
 */
export const DEFAULT_QUOTE_ADAPTERS: readonly QuoteAdapter[] = [
  eastmoneyCnAdapter,
  tencentCnAdapter,
  eastmoneyOtcFundOfficialAdapter,
  eastmoneyOtcFundHistoryFallbackAdapter,
  eastmoneyHkUsAdapter,
  tencentHkUsAdapter,
  yahooHkUsAdapter,
  eastmoneyGoldCnAdapter,
  eastmoneyGoldIntlAdapter,
  yahooGoldIntlAdapter,
  okxCryptoAdapter,
  binanceCryptoAdapter,
  coingeckoCryptoAdapter
]

export const DEFAULT_FX_ADAPTERS: readonly FxAdapter[] = [
  eastmoneyFxAdapter,
  frankfurterFxAdapter,
  exchangeRateApiFxAdapter
]
