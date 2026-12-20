// Pure deterministic 8-Field Unified Instrument Identity engine for Gildstep v1.0.0.
// Explicitly separates (market, exchange, standardSymbol, assetType, currency, quoteUnit,
// tradingTimezone, providerSymbolMap) so identical numeric codes across exchanges or asset types
// (e.g. CN_A index 000922 vs stock 000922) never collide, BSE 920xxx/8xxxxx/43xxxx uniquely map
// to BJ (never SH), and Desktop TS & Android Kotlin share 100% identical identity semantics.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type {
  CurrencyCode,
  InstrumentIdentity,
  InstrumentType,
  Market,
  PriceUnit,
  ProviderSymbolMap
} from '../types/domain'
import { INSTRUMENT_TYPES } from '../types/domain'

export { INSTRUMENT_TYPES }
export type { InstrumentIdentity, InstrumentType, ProviderSymbolMap }

export interface NormalizeInstrumentIdentityInput {
  symbol: string
  market: Market
  instrumentType?: InstrumentType
  assetType?: InstrumentType
  isIndex?: boolean
  currency?: CurrencyCode
  quoteUnit?: PriceUnit
}

const COINGECKO_SYMBOL_MAP: Readonly<Record<string, string>> = {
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

const KNOWN_CRYPTO_STABLECOINS: ReadonlySet<string> = new Set([
  'USDT',
  'USDC',
  'BUSD',
  'TUSD',
  'FDUSD',
  'PYUSD',
  'USDD',
  'USDP',
  'GUSD',
  'EURC',
  'DAI',
  'USDE',
  'USD1',
  'RLUSD',
  'SUSD',
  'LUSD',
  'FRAX'
])

function extractExplicitCnExchange(upper: string): 'SH' | 'SZ' | 'BJ' | null {
  if (/^SH[.:]?\d{6}$/.test(upper) || /\.(?:SH|SS)$/.test(upper)) return 'SH'
  if (/^SZ[.:]?\d{6}$/.test(upper) || /\.SZ$/.test(upper)) return 'SZ'
  if (/^BJ[.:]?\d{6}$/.test(upper) || /\.BJ$/.test(upper)) return 'BJ'
  return null
}

function stripCnExchangeAffixes(upper: string): string {
  const prefixMatch = /^(?:SH|SZ|BJ)[.:]?(\d{6})$/.exec(upper)
  if (prefixMatch) return prefixMatch[1]
  const suffixMatch = /^(\d{6})\.(?:SH|SZ|SS|BJ)$/.exec(upper)
  if (suffixMatch) return suffixMatch[1]
  return upper
}

export function inferCnExchange(code: string, assetType: InstrumentType): 'SH' | 'SZ' | 'BJ' {
  if (assetType === 'index') {
    if (code.startsWith('399')) return 'SZ'
    if (code.startsWith('899')) return 'BJ'
    // CSI / SSE indices (`000001`, `000300`, `000905`, `000922`, `000688`, `000852`, `93xxxx`, etc.)
    return 'SH'
  }
  // Beijing Stock Exchange (43xxxx, 83xxxx, 87xxxx, 88xxxx, 920xxx) MUST be checked before /^[569]/!
  if (/^(?:4|8|92)/.test(code)) return 'BJ'
  // Shanghai Stock Exchange stocks, ETFs & B-shares (5xxxxx, 6xxxxx, 900xxx)
  if (/^[569]/.test(code)) return 'SH'
  // Shenzhen Stock Exchange stocks & ETFs (0xxxxx, 1xxxxx, 2xxxxx, 3xxxxx)
  return 'SZ'
}

function normalizeHkDigits(rawCore: string): string {
  if (!/^\d+$/.test(rawCore)) return rawCore
  if (rawCore.length <= 5) {
    return rawCore.padStart(5, '0')
  }
  const stripped = rawCore.replace(/^0+/, '')
  if (stripped.length > 0 && stripped.length <= 5) {
    return stripped.padStart(5, '0')
  }
  return rawCore
}

function buildIdentityKey(
  market: Market,
  exchange: string,
  assetType: InstrumentType,
  standardSymbol: string
): string {
  return `${market}:${exchange}:${assetType}:${standardSymbol}`
}

function buildIdentityRecord(params: {
  market: Market
  exchange: string
  standardSymbol: string
  assetType: InstrumentType
  currency: CurrencyCode
  quoteUnit: PriceUnit
  tradingTimezone: string
  providerSymbolMap: ProviderSymbolMap
  displaySymbol?: string
}): InstrumentIdentity {
  const displaySymbol = params.displaySymbol ?? params.standardSymbol
  return {
    market: params.market,
    exchange: params.exchange,
    standardSymbol: params.standardSymbol,
    assetType: params.assetType,
    currency: params.currency,
    quoteUnit: params.quoteUnit,
    tradingTimezone: params.tradingTimezone,
    providerSymbolMap: params.providerSymbolMap,
    instrumentType: params.assetType,
    canonicalSymbol: params.standardSymbol,
    displaySymbol,
    identityKey: buildIdentityKey(
      params.market,
      params.exchange,
      params.assetType,
      params.standardSymbol
    )
  }
}

/**
 * Normalizes any market-qualified instrument descriptor into the canonical 8-field `InstrumentIdentity`
 * whose `identityKey` is strictly `${market}:${exchange}:${assetType}:${standardSymbol}`.
 */
export function normalizeInstrumentIdentity(
  input: NormalizeInstrumentIdentityInput
): InstrumentIdentity {
  const market = input.market
  const raw = input.symbol.trim().toUpperCase()
  const explicitType = input.assetType ?? input.instrumentType
  const isIndex = input.isIndex === true || explicitType === 'index' || raw.startsWith('^')

  switch (market) {
    case 'CN_A':
    case 'CN_ETF': {
      const explicitExchange = extractExplicitCnExchange(raw)
      const standardSymbol = stripCnExchangeAffixes(raw)
      const assetType: InstrumentType = isIndex
        ? 'index'
        : (explicitType ?? (market === 'CN_ETF' ? 'etf' : 'stock'))
      const exchange = explicitExchange ?? inferCnExchange(standardSymbol, assetType)
      const eastmoneyPrefix = exchange === 'SH' ? '1' : '0'
      const tencentPrefix = exchange.toLowerCase()
      const yahooSuffix = exchange === 'SH' ? '.SS' : exchange === 'BJ' ? '.BJ' : '.SZ'
      const providerSymbolMap: Record<string, string> =
        standardSymbol.length > 0
          ? {
              eastmoney: `${eastmoneyPrefix}.${standardSymbol}`,
              tencent: `${tencentPrefix}${standardSymbol}`,
              yahoo: `${standardSymbol}${yahooSuffix}`
            }
          : {}
      return buildIdentityRecord({
        market,
        exchange,
        standardSymbol,
        assetType,
        currency: input.currency ?? 'CNY',
        quoteUnit: input.quoteUnit ?? 'share',
        tradingTimezone: 'Asia/Shanghai',
        providerSymbolMap
      })
    }

    case 'CN_OTC_FUND': {
      let core = raw
      if (core.startsWith('OF.')) {
        core = core.slice(3)
      } else if (core.startsWith('F.')) {
        core = core.slice(2)
      } else if (core.endsWith('.OF')) {
        core = core.slice(0, -3)
      }
      const standardSymbol = /^\d{1,6}$/.test(core) ? core.padStart(6, '0') : core
      const assetType: InstrumentType = isIndex ? 'index' : (explicitType ?? 'fund')
      return buildIdentityRecord({
        market,
        exchange: 'CN_OTC',
        standardSymbol,
        assetType,
        currency: input.currency ?? 'CNY',
        quoteUnit: input.quoteUnit ?? 'unit_nav',
        tradingTimezone: 'Asia/Shanghai',
        providerSymbolMap:
          standardSymbol.length > 0 ? { eastmoney_otc_nav: standardSymbol } : {}
      })
    }

    case 'HK': {
      const exchange = 'HKEX'
      if (isIndex) {
        return buildIdentityRecord({
          market,
          exchange,
          standardSymbol: raw,
          assetType: 'index',
          currency: input.currency ?? 'HKD',
          quoteUnit: input.quoteUnit ?? 'share',
          tradingTimezone: 'Asia/Hong_Kong',
          providerSymbolMap: raw.length > 0 ? { yahoo: raw } : {}
        })
      }
      let core = raw
      if (core.startsWith('HK.') || core.startsWith('HK:')) {
        core = core.slice(3)
      } else if (/^HK\d+$/.test(core)) {
        core = core.slice(2)
      } else if (core.endsWith('.HK')) {
        core = core.slice(0, -3)
      }
      const standardSymbol = normalizeHkDigits(core)
      const trimmedHk = standardSymbol.replace(/^0+/, '')
      const yahooHk = `${(trimmedHk.length > 0 ? trimmedHk : '0').padStart(4, '0')}.HK`
      return buildIdentityRecord({
        market,
        exchange,
        standardSymbol,
        assetType: explicitType ?? 'stock',
        currency: input.currency ?? 'HKD',
        quoteUnit: input.quoteUnit ?? 'share',
        tradingTimezone: 'Asia/Hong_Kong',
        providerSymbolMap:
          standardSymbol.length > 0
            ? {
                eastmoney: `116.${standardSymbol}`,
                tencent: `hk${standardSymbol}`,
                yahoo: yahooHk
              }
            : {}
      })
    }

    case 'US': {
      const exchange = 'US'
      if (isIndex) {
        return buildIdentityRecord({
          market,
          exchange,
          standardSymbol: raw,
          assetType: 'index',
          currency: input.currency ?? 'USD',
          quoteUnit: input.quoteUnit ?? 'share',
          tradingTimezone: 'America/New_York',
          providerSymbolMap: raw.length > 0 ? { yahoo: raw } : {}
        })
      }
      // Strip only explicit delimited US prefix/exchange suffix — never strip "US" from USO/USB!
      let core = raw.replace(/^US[.:]/, '').replace(/\.(?:US|OQ|N|AM|P|K)$/, '')
      // Normalize single-letter US share-class separators ("BRK B", "BRK-B", "BRK/B") -> "BRK.B"
      // while leaving preferred shares like "BAC-PL" (2-letter suffix) untouched.
      const classShareMatch = /^([A-Z]{1,4})(?:\s+|[/-])([A-Z])$/.exec(core)
      if (classShareMatch) {
        core = `${classShareMatch[1]}.${classShareMatch[2]}`
      }
      return buildIdentityRecord({
        market,
        exchange,
        standardSymbol: core,
        assetType: explicitType ?? 'stock',
        currency: input.currency ?? 'USD',
        quoteUnit: input.quoteUnit ?? 'share',
        tradingTimezone: 'America/New_York',
        providerSymbolMap:
          core.length > 0
            ? {
                tencent: `us${core}`,
                yahoo: core.replace(/\./g, '-')
              }
            : {}
      })
    }

    case 'JP': {
      const exchange = 'TSE'
      if (isIndex) {
        return buildIdentityRecord({
          market,
          exchange,
          standardSymbol: raw,
          assetType: 'index',
          currency: input.currency ?? 'JPY',
          quoteUnit: input.quoteUnit ?? 'share',
          tradingTimezone: 'Asia/Tokyo',
          providerSymbolMap: raw.length > 0 ? { yahoo: raw } : {}
        })
      }
      let core = raw.replace(/^(?:JP|TYO|TSE)[.:]/, '')
      if (core.endsWith('.T')) {
        core = core.slice(0, -2)
      } else if (core.endsWith('.JP')) {
        core = core.slice(0, -3)
      }
      const displaySymbol = core.length > 0 ? `${core}.T` : ''
      return buildIdentityRecord({
        market,
        exchange,
        standardSymbol: core,
        assetType: explicitType ?? 'stock',
        currency: input.currency ?? 'JPY',
        quoteUnit: input.quoteUnit ?? 'share',
        tradingTimezone: 'Asia/Tokyo',
        providerSymbolMap: displaySymbol.length > 0 ? { yahoo: displaySymbol } : {},
        displaySymbol
      })
    }

    case 'KR': {
      if (isIndex) {
        const exchange = raw.startsWith('^KQ') ? 'KOSDAQ' : 'KRX'
        return buildIdentityRecord({
          market,
          exchange,
          standardSymbol: raw,
          assetType: 'index',
          currency: input.currency ?? 'KRW',
          quoteUnit: input.quoteUnit ?? 'share',
          tradingTimezone: 'Asia/Seoul',
          providerSymbolMap: raw.length > 0 ? { yahoo: raw } : {}
        })
      }
      let explicitExchange: 'KRX' | 'KOSDAQ' | null = null
      let core = raw
      if (/^KOSDAQ[.:]/.test(core)) {
        explicitExchange = 'KOSDAQ'
        core = core.replace(/^KOSDAQ[.:]/, '')
      } else if (/^(?:KR|KRX|KOSPI)[.:]/.test(core)) {
        explicitExchange = 'KRX'
        core = core.replace(/^(?:KR|KRX|KOSPI)[.:]/, '')
      }
      if (core.endsWith('.KR') || core.endsWith('.KRX')) {
        core = core.replace(/\.(?:KR|KRX)$/, '')
      }

      let exchange: 'KRX' | 'KOSDAQ' = explicitExchange ?? 'KRX'
      const suffixMatch = /^(\d{1,6})\.(KS|KQ)$/.exec(core)
      let standardSymbol: string
      if (suffixMatch) {
        standardSymbol = suffixMatch[1].padStart(6, '0')
        exchange = suffixMatch[2] === 'KQ' ? 'KOSDAQ' : 'KRX'
      } else if (/^\d{1,6}$/.test(core)) {
        standardSymbol = core.padStart(6, '0')
      } else if (core.endsWith('.KQ')) {
        standardSymbol = core.slice(0, -3)
        exchange = 'KOSDAQ'
      } else if (core.endsWith('.KS')) {
        standardSymbol = core.slice(0, -3)
        exchange = 'KRX'
      } else {
        standardSymbol = core
      }

      const suffix = exchange === 'KOSDAQ' ? '.KQ' : '.KS'
      const displaySymbol = standardSymbol.length > 0 ? `${standardSymbol}${suffix}` : ''
      return buildIdentityRecord({
        market,
        exchange,
        standardSymbol,
        assetType: explicitType ?? 'stock',
        currency: input.currency ?? 'KRW',
        quoteUnit: input.quoteUnit ?? 'share',
        tradingTimezone: 'Asia/Seoul',
        providerSymbolMap: displaySymbol.length > 0 ? { yahoo: displaySymbol } : {},
        displaySymbol
      })
    }

    case 'GOLD_CN': {
      const compact = raw.replace(/^SGE[_.:-]/, '').replace(/\s+/g, '')
      const standardSymbol =
        compact === 'AU9999' || compact === 'AU99.99'
          ? 'AU99.99'
          : compact === 'AU9995' || compact === 'AU99.95'
            ? 'AU99.95'
            : compact
      const eastmoneyGold =
        standardSymbol === 'AU99.99'
          ? '118.AU9999'
          : standardSymbol === 'AU99.95'
            ? '118.AU9995'
            : `118.${standardSymbol.replace('.', '')}`
      return buildIdentityRecord({
        market,
        exchange: 'SGE',
        standardSymbol,
        assetType: isIndex ? 'index' : (explicitType ?? 'gold'),
        currency: 'CNY',
        quoteUnit: 'gram',
        tradingTimezone: 'Asia/Shanghai',
        providerSymbolMap: standardSymbol.length > 0 ? { eastmoney: eastmoneyGold } : {}
      })
    }

    case 'GOLD_INTL': {
      const compact = raw.replace(/=X$/, '').replace(/[/\-_]/g, '')
      const standardSymbol = compact === 'XAU' || compact === 'XAUUSD' ? 'XAU' : compact
      return buildIdentityRecord({
        market,
        exchange: 'LBMA',
        standardSymbol,
        assetType: isIndex ? 'index' : (explicitType ?? 'gold'),
        currency: 'USD',
        quoteUnit: 'oz',
        tradingTimezone: 'UTC',
        providerSymbolMap:
          standardSymbol === 'XAU'
            ? { eastmoney: '122.XAU', yahoo: 'XAUUSD=X' }
            : standardSymbol.length > 0
              ? { yahoo: standardSymbol }
              : {}
      })
    }

    case 'CRYPTO': {
      let quoteDenom = 'USDT'
      let standardSymbol = raw
      const delimitedQuoteMatch = /^([A-Z0-9]+)[-/_](USDT|USDC|USD)$/.exec(raw)
      if (delimitedQuoteMatch) {
        standardSymbol = delimitedQuoteMatch[1].trim()
        quoteDenom = delimitedQuoteMatch[2]
      } else if (!KNOWN_CRYPTO_STABLECOINS.has(raw)) {
        const concatQuoteMatch = /^([A-Z0-9]{2,})(USDT|USDC|USD)$/.exec(raw)
        if (concatQuoteMatch) {
          standardSymbol = concatQuoteMatch[1].trim()
          quoteDenom = concatQuoteMatch[2]
        }
      }
      const providerMap: Record<string, string> = {}
      if (standardSymbol.length > 0) {
        providerMap.okx = `${standardSymbol}-${quoteDenom}`
        if (quoteDenom !== 'USD') {
          providerMap.binance = `${standardSymbol}${quoteDenom}`
        }
        const gecko = COINGECKO_SYMBOL_MAP[standardSymbol]
        if (gecko) {
          providerMap.coingecko = gecko
        }
      }
      return buildIdentityRecord({
        market,
        exchange: 'CRYPTO',
        standardSymbol,
        assetType: isIndex ? 'index' : (explicitType ?? 'crypto'),
        currency: input.currency ?? 'USD',
        quoteUnit: input.quoteUnit ?? 'coin',
        tradingTimezone: 'UTC',
        providerSymbolMap: providerMap
      })
    }

    case 'CASH_FI': {
      return buildIdentityRecord({
        market,
        exchange: 'CASH_FI',
        standardSymbol: raw,
        assetType: isIndex ? 'index' : (explicitType ?? 'cash'),
        currency: input.currency ?? 'CNY',
        quoteUnit: input.quoteUnit ?? 'fiat',
        tradingTimezone: 'UTC',
        providerSymbolMap: {}
      })
    }

    case 'NON_STANDARD':
    default: {
      return buildIdentityRecord({
        market,
        exchange: market,
        standardSymbol: raw,
        assetType: isIndex ? 'index' : (explicitType ?? 'other'),
        currency: input.currency ?? 'CNY',
        quoteUnit: input.quoteUnit ?? 'share',
        tradingTimezone: 'UTC',
        providerSymbolMap: {}
      })
    }
  }
}

export function areSameInstrument(
  a: NormalizeInstrumentIdentityInput,
  b: NormalizeInstrumentIdentityInput
): boolean {
  const idA = normalizeInstrumentIdentity(a)
  const idB = normalizeInstrumentIdentity(b)
  return idA.standardSymbol.length > 0 && idA.identityKey === idB.identityKey
}

export function buildEastMoneySecidFromIdentity(identity: InstrumentIdentity): string | null {
  if (identity.providerSymbolMap.eastmoney) {
    return identity.providerSymbolMap.eastmoney
  }
  if (identity.standardSymbol.length === 0) return null
  if (identity.market === 'CN_A' || identity.market === 'CN_ETF') {
    if (identity.exchange === 'SH') return `1.${identity.standardSymbol}`
    if (identity.exchange === 'SZ' || identity.exchange === 'BJ') {
      return `0.${identity.standardSymbol}`
    }
  }
  if (identity.market === 'GOLD_CN') {
    if (identity.standardSymbol === 'AU99.99') return '118.AU9999'
    if (identity.standardSymbol === 'AU99.95') return '118.AU9995'
  }
  return null
}

export function buildYahooSymbolFromIdentity(identity: InstrumentIdentity): string {
  if (identity.providerSymbolMap.yahoo) {
    return identity.providerSymbolMap.yahoo
  }
  if (identity.assetType === 'index' && identity.standardSymbol.startsWith('^')) {
    return identity.standardSymbol
  }
  switch (identity.market) {
    case 'JP':
    case 'KR':
      return identity.displaySymbol
    case 'HK': {
      const trimmed = identity.standardSymbol.replace(/^0+/, '')
      const fourDigit = (trimmed.length > 0 ? trimmed : '0').padStart(4, '0')
      return `${fourDigit}.HK`
    }
    case 'US':
      return identity.standardSymbol.replace(/\./g, '-')
    case 'GOLD_INTL':
      return identity.standardSymbol === 'XAU' ? 'XAUUSD=X' : identity.standardSymbol
    default:
      return identity.displaySymbol
  }
}
