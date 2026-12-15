// Pure Single-Layer Fund/ETF Look-Through & Disclosure CSV Parser Engine (Gildstep v0.4, Schema v5).
// Merges direct holdings + single-layer fund top-10 disclosures cleanly without double-counting funds
// alongside constituents and without re-normalizing undisclosed fund sleeves to 100%.
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared, type AppLocale } from '../i18n'
import type {
  ComputedPosition,
  FundDisclosureHolding,
  FundDisclosureRecord,
  LookthroughContributor,
  LookthroughExposureItem,
  LookthroughResult,
  Market
} from '../types/domain'
import { isNonInvestmentAssetClass } from '../types/domain'
import { BPS_SCALE, BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

// ---------------------------------------------------------------------------
// 1. Canonical Underlying Symbol Normalization
// ---------------------------------------------------------------------------

/**
 * Normalizes direct holding symbols and fund disclosure underlying symbols to a canonical key
 * so e.g. `600519.SH`, `SH600519`, and `600519` merge cleanly, and `700.HK` / `0700.HK` / `00700`
 * (HK market) align to `00700`.
 */
export function normalizeUnderlyingKey(symbol: string, market?: Market | null): string {
  let clean = symbol.trim().toUpperCase().replace(/\s+/g, '')
  if (clean.length === 0) return ''

  const hadHkSuffix = clean.endsWith('.HK')
  clean = clean.replace(/\.(SH|SS|SZ|BJ|HK|US|OF)$/i, '')

  // Strip exchange prefix on 6-digit CN A-share/ETF codes (e.g. SH600519 -> 600519)
  const cnPrefixed = /^(?:SH|SZ|BJ)(\d{6})$/.exec(clean)
  if (cnPrefixed) {
    return cnPrefixed[1]
  }

  // Strip HK prefix (e.g. HK00700 -> 00700)
  const hkPrefixed = /^HK(\d{1,5})$/.exec(clean)
  if (hkPrefixed) {
    return hkPrefixed[1].padStart(5, '0')
  }

  if ((market === 'HK' || hadHkSuffix) && /^\d{1,5}$/.test(clean)) {
    return clean.padStart(5, '0')
  }

  return clean
}

// ---------------------------------------------------------------------------
// 2. Fund Disclosure CSV / TSV Parser (Standard & CSRC-2026-05 Aliases)
// ---------------------------------------------------------------------------

export interface ParsedFundDisclosureCsv {
  holdings: FundDisclosureHolding[]
  coverageBps: number
  errors: string[]
  templateVersion: string
}

function splitDelimitedLine(line: string, delimiter: ',' | '\t'): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        current += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  return cells
}

function normalizeHeaderCell(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_（）()％%]/g, '')
}

function detectMarketFromCell(raw: string | undefined): Market | null {
  if (!raw) return null
  const upper = raw.trim().toUpperCase()
  if (!upper) return null
  if (upper === 'CN_A' || upper === 'SH' || upper === 'SZ' || upper === 'A股' || upper === 'CN') {
    return 'CN_A'
  }
  if (upper === 'CN_ETF') return 'CN_ETF'
  if (upper === 'HK' || upper === '港股') return 'HK'
  if (upper === 'US' || upper === '美股' || upper === 'NASDAQ' || upper === 'NYSE') return 'US'
  return null
}

function parseWeightToBps(raw: string, headerIndicatesBps: boolean): number | null {
  const cleaned = raw.trim().replace(/,/g, '')
  if (!cleaned) return null
  const hasPercent = cleaned.endsWith('%') || cleaned.endsWith('％')
  const numericStr = hasPercent ? cleaned.slice(0, -1).trim() : cleaned
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(numericStr)) return null
  const num = Number.parseFloat(numericStr)
  if (!Number.isFinite(num) || num <= 0) return null

  if (headerIndicatesBps && !hasPercent) {
    const bps = Math.round(num)
    return bps > 0 && bps <= BPS_SCALE ? bps : null
  }
  // Percentage value (e.g. 8.52 or 8.52% -> 852 bps)
  const bps = Math.round(num * 100)
  return bps > 0 && bps <= BPS_SCALE ? bps : null
}

/**
 * Parses CSV/TSV fund holding disclosures supporting English standard headers
 * (`rank,symbol,name,weight_pct`) and CSRC-2026-05 Chinese header aliases
 * (`序号,证券代码,证券名称,占基金资产净值比例(%)`).
 * Explicitly preserves tied ranks (duplicate `rank` numbers).
 */
export function parseFundDisclosureCsv(
  rawText: string,
  locale: AppLocale = getAppLocale()
): ParsedFundDisclosureCsv {
  const text = rawText.replace(/^\uFEFF/, '').trim()
  if (!text) {
    return {
      holdings: [],
      coverageBps: 0,
      errors: [tShared(locale, 'market:emptyCsv')],
      templateVersion: 'standard-v1'
    }
  }

  const rawLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  if (rawLines.length < 2) {
    return {
      holdings: [],
      coverageBps: 0,
      errors: [tShared(locale, 'market:incompleteCsv')],
      templateVersion: 'standard-v1'
    }
  }

  const headerLine = rawLines[0]
  const tabCount = (headerLine.match(/\t/g) ?? []).length
  const commaCount = (headerLine.match(/,/g) ?? []).length
  const delimiter: ',' | '\t' = tabCount > commaCount ? '\t' : ','

  const rawHeaders = splitDelimitedLine(headerLine, delimiter)
  const normHeaders = rawHeaders.map(normalizeHeaderCell)

  const findIndex = (aliases: readonly string[]): number =>
    normHeaders.findIndex((h) => aliases.some((a) => h === a || h.includes(a)))

  const rankCol = findIndex(['rank', '序号', '排名', 'no'])
  const symbolCol = findIndex([
    'underlyingsymbol',
    'symbol',
    'ticker',
    'code',
    '证券代码',
    '股票代码',
    '代码'
  ])
  const nameCol = findIndex([
    'underlyingname',
    'holdingname',
    'name',
    '证券名称',
    '股票名称',
    '名称'
  ])
  const weightCol = findIndex([
    'weightbps',
    'weightpct',
    'weight',
    'pct',
    '占基金资产净值比例',
    '占净值比例',
    '持仓占比',
    '权重',
    '比例'
  ])
  const marketCol = findIndex(['market', '市场', '交易所'])

  const isCsrcHeader = normHeaders.some(
    (h) => h.includes('证券代码') || h.includes('占基金资产净值比例')
  )
  const templateVersion = isCsrcHeader ? 'CSRC-2026-05' : 'standard-v1'

  const errors: string[] = []
  if (symbolCol < 0 || weightCol < 0) {
    errors.push(tShared(locale, 'market:missingCsvColumns'))
    return { holdings: [], coverageBps: 0, errors, templateVersion }
  }

  const headerIndicatesBps = normHeaders[weightCol].includes('bps')
  const holdings: FundDisclosureHolding[] = []

  for (let i = 1; i < rawLines.length; i += 1) {
    const cells = splitDelimitedLine(rawLines[i], delimiter)
    const rawSymbol = (cells[symbolCol] ?? '').trim()
    if (!rawSymbol) continue

    const rawName = nameCol >= 0 ? (cells[nameCol] ?? '').trim() : rawSymbol
    const rawWeight = cells[weightCol] ?? ''
    const weightBps = parseWeightToBps(rawWeight, headerIndicatesBps)
    if (weightBps === null) {
      errors.push(tShared(locale, 'market:invalidWeight', { row: i + 1, weight: rawWeight }))
      continue
    }

    let rank = holdings.length + 1
    if (rankCol >= 0 && cells[rankCol]) {
      const parsedRank = Number.parseInt(cells[rankCol].replace(/[^\d]/g, ''), 10)
      if (Number.isSafeInteger(parsedRank) && parsedRank > 0) {
        rank = parsedRank
      }
    }

    const market = marketCol >= 0 ? detectMarketFromCell(cells[marketCol]) : null

    holdings.push({
      rank,
      underlyingSymbol: rawSymbol,
      underlyingName: rawName || rawSymbol,
      market,
      weightBps
    })
  }

  const coverageBps = holdings.reduce((acc, h) => acc + h.weightBps, 0)
  if (coverageBps > BPS_SCALE) {
    errors.push(tShared(locale, 'market:excessWeight', { coverage: coverageBps, limit: BPS_SCALE }))
  }

  return { holdings, coverageBps, errors, templateVersion }
}

// ---------------------------------------------------------------------------
// 3. Single-Layer Portfolio Look-Through Engine
// ---------------------------------------------------------------------------

export interface ComputeLookthroughInput {
  asOfDate: string
  positions: readonly ComputedPosition[]
  disclosures: readonly FundDisclosureRecord[]
  /** Optional liquid cash base minor to include in portfolio total */
  cashBaseMinor?: number
  /** Disclosure staleness threshold in calendar days (default 150 days ~ 1 quarter + filing window) */
  staleThresholdDays?: number
}

function isFundPosition(pos: ComputedPosition): boolean {
  return (
    pos.asset.assetClass === 'etf' ||
    pos.asset.assetClass === 'mutual_fund' ||
    pos.asset.market === 'CN_ETF' ||
    pos.asset.market === 'CN_OTC_FUND'
  )
}

function daysBetweenIso(earlierIso: string, laterIso: string): number {
  const t1 = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`)
  const t2 = Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0
  return Math.floor((t2 - t1) / 86_400_000)
}

function pickLatestDisclosureForFund(
  pos: ComputedPosition,
  disclosures: readonly FundDisclosureRecord[]
): FundDisclosureRecord | null {
  const normFundSym = normalizeUnderlyingKey(pos.asset.symbol, pos.asset.market)
  const matches = disclosures.filter((d) => {
    if (pos.asset.instrumentId && d.instrumentId && d.instrumentId === pos.asset.instrumentId) {
      return true
    }
    return normalizeUnderlyingKey(d.fundSymbol, pos.asset.market) === normFundSym
  })
  if (matches.length === 0) return null
  matches.sort((a, b) => {
    if (a.disclosedAt !== b.disclosedAt) return a.disclosedAt > b.disclosedAt ? -1 : 1
    if (a.reportPeriod !== b.reportPeriod) return a.reportPeriod > b.reportPeriod ? -1 : 1
    return b.createdAt.localeCompare(a.createdAt)
  })
  return matches[0]
}

/**
 * Computes single-layer fund/ETF portfolio look-through exposure.
 *
 * Hard invariants:
 * - Merges direct holdings + indirect fund top-N holdings by normalized symbol key
 *   (e.g. Direct A 5% + Fund F 20% holding A at 8% of NAV => A known exposure = 6.6% / 660 bps).
 * - Undisclosed fund portions stay in `unknownUndisclosedBps` — NEVER re-normalized to 100%.
 * - Disclosed funds are replaced by their constituents + unknown remainder — NEVER double-counted!
 * - Tied ranks (`rank` duplicates) in disclosures are preserved intact.
 */
export function computeSingleLayerLookthrough(
  input: ComputeLookthroughInput,
  locale: AppLocale = getAppLocale()
): LookthroughResult {
  const { asOfDate, positions, disclosures, cashBaseMinor = 0, staleThresholdDays = 150 } = input

  const eligiblePositions = positions.filter(
    (p) =>
      p.includeInInvestment &&
      !isNonInvestmentAssetClass(p.asset.assetClass) &&
      (p.marketValueBaseMinor ?? 0) > 0
  )

  let totalPortfolioBig = BigInt(Math.max(0, cashBaseMinor))
  for (const pos of eligiblePositions) {
    totalPortfolioBig += BigInt(pos.marketValueBaseMinor ?? 0)
  }

  if (totalPortfolioBig <= 0n) {
    return {
      asOfDate,
      totalPortfolioBaseMinor: 0,
      knownDisclosedBps: 0,
      unknownUndisclosedBps: 0,
      items: [],
      disclosuresUsed: [],
      staleOrMissingFunds: []
    }
  }

  interface ExposureAccumulator {
    underlyingKey: string
    underlyingSymbol: string
    underlyingName: string
    directValueBig: bigint
    indirectValueBig: bigint
    contributors: LookthroughContributor[]
  }

  const accByKey = new Map<string, ExposureAccumulator>()
  const disclosuresUsedMap = new Map<string, LookthroughResult['disclosuresUsed'][number]>()
  const staleOrMissingFunds: LookthroughResult['staleOrMissingFunds'] = []

  const getOrCreateAcc = (key: string, symbol: string, name: string): ExposureAccumulator => {
    let acc = accByKey.get(key)
    if (!acc) {
      acc = {
        underlyingKey: key,
        underlyingSymbol: symbol,
        underlyingName: name,
        directValueBig: 0n,
        indirectValueBig: 0n,
        contributors: []
      }
      accByKey.set(key, acc)
    }
    return acc
  }

  let knownDisclosedValueBig = 0n

  for (const pos of eligiblePositions) {
    const posValBig = BigInt(pos.marketValueBaseMinor ?? 0)
    const fundFlag = isFundPosition(pos)

    if (!fundFlag) {
      const key = normalizeUnderlyingKey(pos.asset.symbol, pos.asset.market)
      const acc = getOrCreateAcc(key, pos.asset.symbol, pos.asset.name)
      acc.directValueBig += posValBig
      knownDisclosedValueBig += posValBig
      const contributionBps = toSafeNumber(
        mulDivHalfEven(posValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
        'directContribBps'
      )
      acc.contributors.push({
        sourceLabel: `${pos.asset.name} (${pos.asset.symbol})`,
        kind: 'direct',
        contributionBps,
        valueBaseMinor: toSafeNumber(posValBig, 'directContribVal')
      })
      continue
    }

    // Fund / ETF position: attempt single-layer look-through
    const disclosure = pickLatestDisclosureForFund(pos, disclosures)
    if (!disclosure || disclosure.holdings.length === 0) {
      staleOrMissingFunds.push({
        assetId: pos.assetId,
        symbol: pos.asset.symbol,
        name: pos.asset.name,
        reason: tShared(locale, 'market:missingDisclosure')
      })
      continue
    }

    // Check staleness
    const ageDays = daysBetweenIso(disclosure.disclosedAt, asOfDate)
    if (ageDays > staleThresholdDays) {
      staleOrMissingFunds.push({
        assetId: pos.assetId,
        symbol: pos.asset.symbol,
        name: pos.asset.name,
        reason: tShared(locale, 'market:staleDisclosure', { date: disclosure.disclosedAt, days: ageDays })
      })
    }

    if (!disclosuresUsedMap.has(disclosure.id)) {
      disclosuresUsedMap.set(disclosure.id, {
        fundSymbol: disclosure.fundSymbol,
        fundName: disclosure.fundName,
        reportPeriod: disclosure.reportPeriod,
        disclosedAt: disclosure.disclosedAt,
        coverageBps: disclosure.coverageBps,
        sourceUrl: disclosure.sourceUrl,
        templateVersion: disclosure.templateVersion
      })
    }

    const fundWeightInPortfolioBps = toSafeNumber(
      mulDivHalfEven(posValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
      'fundPortfolioWeightBps'
    )

    // Distribute disclosed holdings strictly up to fund value (never double-counting fund itself)
    let remainingFundValBig = posValBig
    for (const h of disclosure.holdings) {
      if (h.weightBps <= 0 || remainingFundValBig <= 0n) continue
      const rawIndirectValBig = mulDivHalfEven(posValBig, BigInt(h.weightBps), BPS_SCALE_BIGINT)
      const indirectValBig =
        rawIndirectValBig <= remainingFundValBig ? rawIndirectValBig : remainingFundValBig
      if (indirectValBig <= 0n) continue

      remainingFundValBig -= indirectValBig
      knownDisclosedValueBig += indirectValBig

      const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market)
      const acc = getOrCreateAcc(key, h.underlyingSymbol, h.underlyingName)
      acc.indirectValueBig += indirectValBig

      const contributionBps = toSafeNumber(
        mulDivHalfEven(indirectValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
        'indirectContribBps'
      )
      acc.contributors.push({
        sourceLabel: `${pos.asset.name} (${pos.asset.symbol})`,
        kind: 'fund_indirect',
        fundWeightInPortfolioBps,
        underlyingWeightInFundBps: h.weightBps,
        contributionBps,
        valueBaseMinor: toSafeNumber(indirectValBig, 'indirectContribVal')
      })
    }
    // Note: remainingFundValBig (undisclosed sleeve) intentionally stays out of knownDisclosedValueBig
    // so it is preserved transparently in unknownUndisclosedBps!
  }

  const items: LookthroughExposureItem[] = []
  for (const acc of accByKey.values()) {
    const totalKnownValBig = acc.directValueBig + acc.indirectValueBig
    const directWeightBps = toSafeNumber(
      mulDivHalfEven(acc.directValueBig, BPS_SCALE_BIGINT, totalPortfolioBig),
      'ltDirectBps'
    )
    const indirectWeightBps = toSafeNumber(
      mulDivHalfEven(acc.indirectValueBig, BPS_SCALE_BIGINT, totalPortfolioBig),
      'ltIndirectBps'
    )
    const totalKnownWeightBps = toSafeNumber(
      mulDivHalfEven(totalKnownValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
      'ltTotalBps'
    )

    items.push({
      underlyingKey: acc.underlyingKey,
      underlyingSymbol: acc.underlyingSymbol,
      underlyingName: acc.underlyingName,
      directWeightBps,
      indirectWeightBps,
      totalKnownWeightBps,
      directValueBaseMinor: toSafeNumber(acc.directValueBig, 'ltDirectVal'),
      indirectValueBaseMinor: toSafeNumber(acc.indirectValueBig, 'ltIndirectVal'),
      totalKnownValueBaseMinor: toSafeNumber(totalKnownValBig, 'ltTotalVal'),
      contributors: acc.contributors
    })
  }

  items.sort((a, b) => {
    if (b.totalKnownValueBaseMinor !== a.totalKnownValueBaseMinor) {
      return b.totalKnownValueBaseMinor - a.totalKnownValueBaseMinor
    }
    return a.underlyingKey.localeCompare(b.underlyingKey)
  })

  // If cashBaseMinor was included in totalPortfolioBig, count cash as known non-undisclosed sleeve
  const totalKnownWithCashBig = knownDisclosedValueBig + BigInt(Math.max(0, cashBaseMinor))
  const cappedKnownBig =
    totalKnownWithCashBig <= totalPortfolioBig ? totalKnownWithCashBig : totalPortfolioBig
  const knownDisclosedBps = toSafeNumber(
    mulDivHalfEven(cappedKnownBig, BPS_SCALE_BIGINT, totalPortfolioBig),
    'knownDisclosedBps'
  )
  const unknownUndisclosedBps = Math.max(0, BPS_SCALE - knownDisclosedBps)

  return {
    asOfDate,
    totalPortfolioBaseMinor: toSafeNumber(totalPortfolioBig, 'ltTotalPortfolio'),
    knownDisclosedBps,
    unknownUndisclosedBps,
    items,
    disclosuresUsed: Array.from(disclosuresUsedMap.values()),
    staleOrMissingFunds
  }
}
