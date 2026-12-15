// Pure deterministic Unified Instrument Identity engine for Gildstep v1.1.0 (P1-14 & P1-29).
// Explicitly separates exchange + instrumentType (`index` vs `stock`/`etf`/`fund`/`gold`/`crypto`)
// so identical numeric codes across exchanges or asset types (e.g. CN_A index 000922 vs stock 000922)
// never collide, while renderer & main share identical equivalence semantics (e.g. 7203.T === 7203).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { InstrumentIdentity, InstrumentType, Market } from '../types/domain'
import { INSTRUMENT_TYPES } from '../types/domain'

export { INSTRUMENT_TYPES }
export type { InstrumentIdentity, InstrumentType }

export interface NormalizeInstrumentIdentityInput {
  symbol: string
  market: Market
  instrumentType?: InstrumentType
  isIndex?: boolean
}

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

function inferCnExchange(code: string, instrumentType: InstrumentType): 'SH' | 'SZ' | 'BJ' {
  if (instrumentType === 'index') {
    if (code.startsWith('399')) return 'SZ'
    if (code.startsWith('899')) return 'BJ'
    // CSI / SSE indices (`000001`, `000300`, `000905`, `000922`, `000688`, `000852`, `93xxxx`, etc.)
    return 'SH'
  }
  // Beijing Stock Exchange (43xxxx, 83xxxx, 87xxxx, 88xxxx, 920xxx)
  if (/^(?:4|8|92)/.test(code)) return 'BJ'
  // Shanghai Stock Exchange stocks & ETFs (5xxxxx, 6xxxxx, 900xxx)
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
  instrumentType: InstrumentType,
  canonicalSymbol: string
): string {
  return `${market}:${exchange}:${instrumentType}:${canonicalSymbol}`
}

/**
 * Normalizes any market-qualified instrument descriptor into a canonical `InstrumentIdentity`
 * whose `identityKey` is strictly `${market}:${exchange}:${instrumentType}:${canonicalSymbol}`.
 *
 * Guarantees:
 * - CN index vs stock separation: `000922` (`isIndex=true` -> `CN_A:SH:index:000922`) never
 *   collides with `000922` (`isIndex=false` -> `CN_A:SZ:stock:000922`).
 * - JP equivalence: `'7203.T'` and `'7203'` both normalize to `canonicalSymbol='7203'`,
 *   `displaySymbol='7203.T'`, `exchange='TSE'`, `identityKey='JP:TSE:stock:7203'`.
 * - KR exchange separation: `'005930.KS'` -> `exchange='KRX'`, `'247540.KQ'` -> `exchange='KOSDAQ'`.
 * - HK 5-digit zero padding (`'700'` / `'0700.HK'` -> `'00700'`).
 * - US uppercase class dot preservation (`'brk.b'` / `'BRK-B'` / `'US.BRK.B'` -> `'BRK.B'`).
 */
export function normalizeInstrumentIdentity(
  input: NormalizeInstrumentIdentityInput
): InstrumentIdentity {
  const market = input.market
  const raw = input.symbol.trim().toUpperCase()
  const isIndex =
    input.isIndex === true || input.instrumentType === 'index' || raw.startsWith('^')

  switch (market) {
    case 'CN_A':
    case 'CN_ETF': {
      const explicitExchange = extractExplicitCnExchange(raw)
      const canonicalSymbol = stripCnExchangeAffixes(raw)
      const instrumentType: InstrumentType = isIndex
        ? 'index'
        : (input.instrumentType ?? (market === 'CN_ETF' ? 'etf' : 'stock'))
      const exchange = explicitExchange ?? inferCnExchange(canonicalSymbol, instrumentType)
      const displaySymbol = canonicalSymbol
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol,
        displaySymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, canonicalSymbol)
      }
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
      const canonicalSymbol = /^\d{1,6}$/.test(core) ? core.padStart(6, '0') : core
      const instrumentType: InstrumentType = isIndex ? 'index' : (input.instrumentType ?? 'fund')
      const exchange = 'CN_OTC'
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol,
        displaySymbol: canonicalSymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, canonicalSymbol)
      }
    }

    case 'HK': {
      const exchange = 'HKEX'
      if (isIndex) {
        const canonicalSymbol = raw
        return {
          market,
          exchange,
          instrumentType: 'index',
          canonicalSymbol,
          displaySymbol: canonicalSymbol,
          identityKey: buildIdentityKey(market, exchange, 'index', canonicalSymbol)
        }
      }
      let core = raw
      if (core.startsWith('HK.') || core.startsWith('HK:')) {
        core = core.slice(3)
      } else if (/^HK\d+$/.test(core)) {
        core = core.slice(2)
      } else if (core.endsWith('.HK')) {
        core = core.slice(0, -3)
      }
      const canonicalSymbol = normalizeHkDigits(core)
      const instrumentType: InstrumentType = input.instrumentType ?? 'stock'
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol,
        displaySymbol: canonicalSymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, canonicalSymbol)
      }
    }

    case 'US': {
      const exchange = 'US'
      if (isIndex) {
        const canonicalSymbol = raw
        return {
          market,
          exchange,
          instrumentType: 'index',
          canonicalSymbol,
          displaySymbol: canonicalSymbol,
          identityKey: buildIdentityKey(market, exchange, 'index', canonicalSymbol)
        }
      }
      // Strip only explicit delimited US prefix/exchange suffix — never strip "US" from USO/USB!
      let core = raw.replace(/^US[.:]/, '').replace(/\.(?:US|OQ|N|AM|P|K)$/, '')
      // Normalize single-letter share-class hyphen (e.g. BRK-B -> BRK.B)
      const classHyphenMatch = /^([A-Z]{1,4})-([A-Z])$/.exec(core)
      if (classHyphenMatch) {
        core = `${classHyphenMatch[1]}.${classHyphenMatch[2]}`
      }
      const instrumentType: InstrumentType = input.instrumentType ?? 'stock'
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol: core,
        displaySymbol: core,
        identityKey: buildIdentityKey(market, exchange, instrumentType, core)
      }
    }

    case 'JP': {
      const exchange = 'TSE'
      if (isIndex) {
        const canonicalSymbol = raw
        return {
          market,
          exchange,
          instrumentType: 'index',
          canonicalSymbol,
          displaySymbol: canonicalSymbol,
          identityKey: buildIdentityKey(market, exchange, 'index', canonicalSymbol)
        }
      }
      let core = raw.replace(/^(?:JP|TYO|TSE)[.:]/, '')
      if (core.endsWith('.T')) {
        core = core.slice(0, -2)
      } else if (core.endsWith('.JP')) {
        core = core.slice(0, -3)
      }
      const instrumentType: InstrumentType = input.instrumentType ?? 'stock'
      const displaySymbol = core.length > 0 ? `${core}.T` : ''
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol: core,
        displaySymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, core)
      }
    }

    case 'KR': {
      if (isIndex) {
        const canonicalSymbol = raw
        const exchange = canonicalSymbol.startsWith('^KQ') ? 'KOSDAQ' : 'KRX'
        return {
          market,
          exchange,
          instrumentType: 'index',
          canonicalSymbol,
          displaySymbol: canonicalSymbol,
          identityKey: buildIdentityKey(market, exchange, 'index', canonicalSymbol)
        }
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
      let canonicalSymbol: string
      if (suffixMatch) {
        canonicalSymbol = suffixMatch[1].padStart(6, '0')
        exchange = suffixMatch[2] === 'KQ' ? 'KOSDAQ' : 'KRX'
      } else if (/^\d{1,6}$/.test(core)) {
        canonicalSymbol = core.padStart(6, '0')
      } else if (core.endsWith('.KQ')) {
        canonicalSymbol = core.slice(0, -3)
        exchange = 'KOSDAQ'
      } else if (core.endsWith('.KS')) {
        canonicalSymbol = core.slice(0, -3)
        exchange = 'KRX'
      } else {
        canonicalSymbol = core
      }

      const instrumentType: InstrumentType = input.instrumentType ?? 'stock'
      const suffix = exchange === 'KOSDAQ' ? '.KQ' : '.KS'
      const displaySymbol = canonicalSymbol.length > 0 ? `${canonicalSymbol}${suffix}` : ''
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol,
        displaySymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, canonicalSymbol)
      }
    }

    case 'GOLD_CN': {
      const compact = raw.replace(/^SGE[_.:-]/, '').replace(/\s+/g, '')
      const canonicalSymbol =
        compact === 'AU9999' || compact === 'AU99.99'
          ? 'AU99.99'
          : compact === 'AU9995' || compact === 'AU99.95'
            ? 'AU99.95'
            : compact
      const instrumentType: InstrumentType = isIndex ? 'index' : (input.instrumentType ?? 'gold')
      const exchange = 'SGE'
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol,
        displaySymbol: canonicalSymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, canonicalSymbol)
      }
    }

    case 'GOLD_INTL': {
      const compact = raw.replace(/=X$/, '').replace(/[/\-_]/g, '')
      const canonicalSymbol = compact === 'XAU' || compact === 'XAUUSD' ? 'XAU' : compact
      const instrumentType: InstrumentType = isIndex ? 'index' : (input.instrumentType ?? 'gold')
      const exchange = 'LBMA'
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol,
        displaySymbol: canonicalSymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, canonicalSymbol)
      }
    }

    case 'CRYPTO': {
      const canonicalSymbol = raw.replace(/[-/_](?:USDT|USDC|USD)$/, '').trim()
      const instrumentType: InstrumentType = isIndex ? 'index' : (input.instrumentType ?? 'crypto')
      const exchange = 'CRYPTO'
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol,
        displaySymbol: canonicalSymbol,
        identityKey: buildIdentityKey(market, exchange, instrumentType, canonicalSymbol)
      }
    }

    case 'CASH_FI':
    case 'NON_STANDARD':
    default: {
      const instrumentType: InstrumentType = isIndex ? 'index' : (input.instrumentType ?? 'other')
      const exchange = market
      return {
        market,
        exchange,
        instrumentType,
        canonicalSymbol: raw,
        displaySymbol: raw,
        identityKey: buildIdentityKey(market, exchange, instrumentType, raw)
      }
    }
  }
}

/**
 * Shared equivalence check across renderer and main process (P1-29):
 * e.g. `7203.T` === `7203` on JP, `700` === `00700.HK` on HK, `brk.b` === `BRK-B` on US,
 * while CN index `000922` (`isIndex: true`) NEVER matches CN stock `000922` (`isIndex: false`).
 */
export function areSameInstrument(
  a: NormalizeInstrumentIdentityInput,
  b: NormalizeInstrumentIdentityInput
): boolean {
  const idA = normalizeInstrumentIdentity(a)
  const idB = normalizeInstrumentIdentity(b)
  return idA.canonicalSymbol.length > 0 && idA.identityKey === idB.identityKey
}

/**
 * Helper to derive EastMoney `secid` directly from a normalized CN / SGE `InstrumentIdentity`,
 * ensuring CN indices (`1.000922`) and SZ stocks (`0.000922`) can never collide upstream.
 */
export function buildEastMoneySecidFromIdentity(identity: InstrumentIdentity): string | null {
  if (identity.canonicalSymbol.length === 0) return null
  if (identity.market === 'CN_A' || identity.market === 'CN_ETF') {
    if (identity.exchange === 'SH') return `1.${identity.canonicalSymbol}`
    if (identity.exchange === 'SZ' || identity.exchange === 'BJ') {
      return `0.${identity.canonicalSymbol}`
    }
  }
  if (identity.market === 'GOLD_CN') {
    if (identity.canonicalSymbol === 'AU99.99') return '118.AU9999'
    if (identity.canonicalSymbol === 'AU99.95') return '118.AU9995'
  }
  return null
}

/**
 * Helper to derive Yahoo Finance ticker format from a normalized `InstrumentIdentity`.
 */
export function buildYahooSymbolFromIdentity(identity: InstrumentIdentity): string {
  if (identity.instrumentType === 'index' && identity.canonicalSymbol.startsWith('^')) {
    return identity.canonicalSymbol
  }
  switch (identity.market) {
    case 'JP':
      return identity.displaySymbol
    case 'KR':
      return identity.displaySymbol
    case 'HK': {
      const trimmed = identity.canonicalSymbol.replace(/^0+/, '')
      const fourDigit = (trimmed.length > 0 ? trimmed : '0').padStart(4, '0')
      return `${fourDigit}.HK`
    }
    case 'US':
      return identity.canonicalSymbol.replace(/\./g, '-')
    case 'GOLD_INTL':
      return identity.canonicalSymbol === 'XAU' ? 'XAUUSD=X' : identity.canonicalSymbol
    default:
      return identity.displaySymbol
  }
}
