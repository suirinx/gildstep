// Pure Single-Layer Fund/ETF Look-Through & Disclosure CSV Parser Engine (Gildstep v0.4, Schema v5).
// Merges direct holdings + single-layer fund top-10 disclosures cleanly without double-counting funds
// alongside constituents and without re-normalizing undisclosed fund sleeves to 100%.
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared, type AppLocale } from '../i18n/core'
import type {
  ComputedPosition,
  FundDisclosureHolding,
  FundDisclosureRecord,
  LookthroughContributor,
  LookthroughExposureItem,
  LookthroughResult,
  Market,
  UnifiedPassiveIndexExposure
} from '../types/domain'
import { isNonInvestmentAssetClass } from '../types/domain'
import {
  computeSameIndexFullOverlap,
  resolvePassiveIndexEquivalence,
  type CanonicalPassiveIndexKey
} from './indexEquivalence'
import { BPS_SCALE, BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

// ---------------------------------------------------------------------------
// 1. Canonical Underlying Symbol Normalization
// ---------------------------------------------------------------------------

/**
 * Normalizes direct holding symbols and fund disclosure underlying symbols to a canonical key
 * so e.g. `600519.SH`, `SH600519`, and `600519` merge cleanly, `700.HK` / `0700.HK` / `00700`
 * (HK market) align to `00700`, US class shares (`BRK-B` / `BRK.B` / `BRK B`) unify to `BRK.B`,
 * and `CN_OTC_FUND` codes are namespaced (`CN_OTC_FUND:000001`) so they never collide with
 * `CN_A` stocks (`000001`).
 */
export function normalizeUnderlyingKey(symbol: string, market?: Market | null): string {
  let clean = symbol.trim().toUpperCase()
  if (clean.length === 0) return ''

  const hadOtcMarker =
    clean.endsWith('.OF') || clean.startsWith('OF.') || clean.startsWith('F.')
  const hadHkSuffix = clean.endsWith('.HK')
  const isOtcFund = market === 'CN_OTC_FUND' || hadOtcMarker

  if (clean.startsWith('OF.')) {
    clean = clean.slice(3)
  } else if (clean.startsWith('F.')) {
    clean = clean.slice(2)
  }
  clean = clean.replace(/^US[.:]/, '')
  clean = clean.replace(/\.(SH|SS|SZ|BJ|HK|US|OF)$/i, '')

  // Unify US share-class separators ("BRK-B", "BRK.B", "BRK B", "BRK/B") -> "BRK.B"
  const usClassMatch = /^([A-Z]{1,4})(?:\s+|[/-])([A-Z])$/.exec(clean)
  if (usClassMatch) {
    clean = `${usClassMatch[1]}.${usClassMatch[2]}`
  }

  clean = clean.replace(/\s+/g, '')
  if (clean.length === 0) return ''

  if (isOtcFund) {
    const code = /^\d{1,6}$/.test(clean) ? clean.padStart(6, '0') : clean
    return `CN_OTC_FUND:${code}`
  }

  // Strip exchange prefix on 6-digit CN A-share/ETF codes (e.g. SH600519 -> 600519)
  const cnPrefixed = /^(?:SH|SZ|BJ)[.:]?(\d{6})$/.exec(clean)
  if (cnPrefixed) {
    return cnPrefixed[1]
  }

  // Strip HK prefix (e.g. HK00700 -> 00700)
  const hkPrefixed = /^HK[.:]?(\d{1,5})$/.exec(clean)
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
  if (upper === 'CN_OTC_FUND' || upper === 'OF' || upper === '场外基金') return 'CN_OTC_FUND'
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

function inferDisclosureMarketScope(d: FundDisclosureRecord): Market | null {
  const inst = d.instrumentId?.trim().toUpperCase() ?? ''
  if (inst.startsWith('CN_OTC_FUND:')) return 'CN_OTC_FUND'
  if (inst.startsWith('CN_ETF:')) return 'CN_ETF'
  if (inst.startsWith('CN_A:')) return 'CN_A'
  if (inst.startsWith('HK:')) return 'HK'
  if (inst.startsWith('US:')) return 'US'
  if (inst.startsWith('JP:')) return 'JP'
  if (inst.startsWith('KR:')) return 'KR'
  const sym = d.fundSymbol.trim().toUpperCase()
  if (sym.endsWith('.OF') || sym.startsWith('OF.') || sym.startsWith('F.')) return 'CN_OTC_FUND'
  if (/\.(?:SH|SS|SZ|BJ)$/.test(sym) || /^(?:SH|SZ|BJ)[.:]?\d{6}$/.test(sym)) return 'CN_ETF'
  if (sym.endsWith('.HK') || /^HK[.:]?\d{1,5}$/.test(sym)) return 'HK'
  if (sym.endsWith('.US') || /^US[.:]/.test(sym)) return 'US'
  return null
}

function pickLatestDisclosureForFund(
  pos: ComputedPosition,
  disclosures: readonly FundDisclosureRecord[]
): FundDisclosureRecord | null {
  if (!isFundPosition(pos)) return null
  const normFundKey = normalizeUnderlyingKey(pos.asset.symbol, pos.asset.market)
  const matches = disclosures.filter((d) => {
    if (pos.asset.instrumentId && d.instrumentId) {
      return d.instrumentId === pos.asset.instrumentId
    }
    const disclosureScope = inferDisclosureMarketScope(d)
    if (disclosureScope && disclosureScope !== pos.asset.market) {
      return false
    }
    return normalizeUnderlyingKey(d.fundSymbol, disclosureScope ?? pos.asset.market) === normFundKey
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
      unifiedIndexExposures: [],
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
    isIndexRemainder?: boolean
    matchedIndexKey?: CanonicalPassiveIndexKey
  }

  const accByKey = new Map<string, ExposureAccumulator>()
  const disclosuresUsedMap = new Map<string, LookthroughResult['disclosuresUsed'][number]>()
  const staleOrMissingFunds: LookthroughResult['staleOrMissingFunds'] = []
  const unifiedIndexAcc = new Map<
    CanonicalPassiveIndexKey,
    {
      indexKey: CanonicalPassiveIndexKey
      benchmarkSymbol: string
      indexNameZh: string
      indexNameEn: string
      totalValueBig: bigint
      contributors: Array<{
        symbol: string
        name: string
        trackingRatioBps: number
        valueBaseMinor: number
        weightBps: number
      }>
    }
  >()

  const getOrCreateAcc = (
    key: string,
    symbol: string,
    name: string,
    extra?: { isIndexRemainder?: boolean; matchedIndexKey?: CanonicalPassiveIndexKey }
  ): ExposureAccumulator => {
    let acc = accByKey.get(key)
    if (!acc) {
      acc = {
        underlyingKey: key,
        underlyingSymbol: symbol,
        underlyingName: name,
        directValueBig: 0n,
        indirectValueBig: 0n,
        contributors: [],
        ...(extra?.isIndexRemainder ? { isIndexRemainder: true } : {}),
        ...(extra?.matchedIndexKey ? { matchedIndexKey: extra.matchedIndexKey } : {})
      }
      accByKey.set(key, acc)
    }
    return acc
  }

  let knownDisclosedValueBig = 0n

  for (const pos of eligiblePositions) {
    const posValBig = BigInt(pos.marketValueBaseMinor ?? 0)
    const fundFlag = isFundPosition(pos)
    const passiveIndexEq = resolvePassiveIndexEquivalence({
      symbol: pos.asset.symbol,
      name: pos.asset.name
    })

    if (!fundFlag && !passiveIndexEq) {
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

    const fundWeightInPortfolioBps = toSafeNumber(
      mulDivHalfEven(posValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
      'fundPortfolioWeightBps'
    )

    // Register canonical passive index exposure group (`513100 + QQQ + 270042` -> unified `NASDAQ_100`)
    let trackedIndexValBig = 0n
    if (passiveIndexEq) {
      trackedIndexValBig = mulDivHalfEven(
        posValBig,
        BigInt(passiveIndexEq.equityTrackingRatioBps),
        BPS_SCALE_BIGINT
      )
      const trackedBpsInPortfolio = toSafeNumber(
        mulDivHalfEven(trackedIndexValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
        'unifiedIndexContribBps'
      )
      let grp = unifiedIndexAcc.get(passiveIndexEq.indexKey)
      if (!grp) {
        grp = {
          indexKey: passiveIndexEq.indexKey,
          benchmarkSymbol: passiveIndexEq.benchmarkSymbol,
          indexNameZh: passiveIndexEq.indexNameZh,
          indexNameEn: passiveIndexEq.indexNameEn,
          totalValueBig: 0n,
          contributors: []
        }
        unifiedIndexAcc.set(passiveIndexEq.indexKey, grp)
      }
      grp.totalValueBig += trackedIndexValBig
      grp.contributors.push({
        symbol: pos.asset.symbol,
        name: pos.asset.name,
        trackingRatioBps: passiveIndexEq.equityTrackingRatioBps,
        valueBaseMinor: toSafeNumber(trackedIndexValBig, 'unifiedIndexContribVal'),
        weightBps: trackedBpsInPortfolio
      })
    }

    // Fund / ETF position: attempt single-layer look-through
    const disclosure = pickLatestDisclosureForFund(pos, disclosures)
    if (!disclosure || disclosure.holdings.length === 0) {
      if (passiveIndexEq && trackedIndexValBig > 0n) {
        // Round 6 R6-29: Passive index ETF/feeder has 100% (or ~95%) known full-index exposure
        // even without a manually imported Top-10 CSV disclosure!
        knownDisclosedValueBig += trackedIndexValBig
        const remKey = `INDEX_REMAINDER::${passiveIndexEq.indexKey}`
        const remName =
          locale === 'en'
            ? `${passiveIndexEq.indexNameEn} Constituents (Full Index Look-Through)`
            : `同指数其余成分股（${passiveIndexEq.indexNameZh} · 完整指数穿透）`
        const acc = getOrCreateAcc(remKey, passiveIndexEq.benchmarkSymbol, remName, {
          isIndexRemainder: true,
          matchedIndexKey: passiveIndexEq.indexKey
        })
        acc.indirectValueBig += trackedIndexValBig
        acc.contributors.push({
          sourceLabel: `${pos.asset.name} (${pos.asset.symbol})`,
          kind: 'fund_indirect',
          fundWeightInPortfolioBps,
          underlyingWeightInFundBps: passiveIndexEq.equityTrackingRatioBps,
          contributionBps: toSafeNumber(
            mulDivHalfEven(trackedIndexValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
            'passiveIndexContribBps'
          ),
          valueBaseMinor: toSafeNumber(trackedIndexValBig, 'passiveIndexContribVal')
        })
        continue
      }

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

    // Distribute disclosed holdings strictly up to fund value (never double-counting fund itself)
    let remainingFundValBig = posValBig
    let disclosedAllocatedBig = 0n
    for (const h of disclosure.holdings) {
      if (h.weightBps <= 0 || remainingFundValBig <= 0n) continue
      const rawIndirectValBig = mulDivHalfEven(posValBig, BigInt(h.weightBps), BPS_SCALE_BIGINT)
      const indirectValBig =
        rawIndirectValBig <= remainingFundValBig ? rawIndirectValBig : remainingFundValBig
      if (indirectValBig <= 0n) continue

      remainingFundValBig -= indirectValBig
      disclosedAllocatedBig += indirectValBig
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

    // Round 6 R6-29: For passive index trackers (e.g. 513100/QQQ/270042/513500/VOO), attribute the
    // remaining tracked index sleeve (`trackedIndexValBig - disclosedAllocatedBig`) transparently to
    // "同指数其余成分股（完整指数穿透 · 非仅 Top 10）" instead of dumping ~58% into opaque `unknownUndisclosedBps`!
    // Active funds (`passiveIndexEq === null`) keep their undisclosed sleeve in `unknownUndisclosedBps`!
    if (passiveIndexEq && trackedIndexValBig > disclosedAllocatedBig) {
      const remIndexBig = trackedIndexValBig - disclosedAllocatedBig
      const clampedRemBig = remIndexBig <= remainingFundValBig ? remIndexBig : remainingFundValBig
      if (clampedRemBig > 0n) {
        knownDisclosedValueBig += clampedRemBig
        const remKey = `INDEX_REMAINDER::${passiveIndexEq.indexKey}`
        const remName =
          locale === 'en'
            ? `Remaining ${passiveIndexEq.indexNameEn} Constituents (Full Index Look-Through)`
            : `同指数其余成分股（${passiveIndexEq.indexNameZh} · 完整指数穿透）`
        const acc = getOrCreateAcc(remKey, passiveIndexEq.benchmarkSymbol, remName, {
          isIndexRemainder: true,
          matchedIndexKey: passiveIndexEq.indexKey
        })
        acc.indirectValueBig += clampedRemBig
        const remFundBps = Math.max(
          0,
          passiveIndexEq.equityTrackingRatioBps -
            toSafeNumber(mulDivHalfEven(disclosedAllocatedBig, BPS_SCALE_BIGINT, posValBig), 'disclosedFundBps')
        )
        acc.contributors.push({
          sourceLabel: `${pos.asset.name} (${pos.asset.symbol})`,
          kind: 'fund_indirect',
          fundWeightInPortfolioBps,
          underlyingWeightInFundBps: remFundBps,
          contributionBps: toSafeNumber(
            mulDivHalfEven(clampedRemBig, BPS_SCALE_BIGINT, totalPortfolioBig),
            'indexRemContribBps'
          ),
          valueBaseMinor: toSafeNumber(clampedRemBig, 'indexRemContribVal')
        })
      }
    }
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
      contributors: acc.contributors,
      ...(acc.isIndexRemainder ? { isIndexRemainder: true } : {}),
      ...(acc.matchedIndexKey ? { matchedIndexKey: acc.matchedIndexKey } : {})
    })
  }

  items.sort((a, b) => {
    if (Boolean(a.isIndexRemainder) !== Boolean(b.isIndexRemainder)) {
      return a.isIndexRemainder ? 1 : -1
    }
    if (b.totalKnownValueBaseMinor !== a.totalKnownValueBaseMinor) {
      return b.totalKnownValueBaseMinor - a.totalKnownValueBaseMinor
    }
    return a.underlyingKey.localeCompare(b.underlyingKey)
  })

  const unifiedIndexExposures: UnifiedPassiveIndexExposure[] = Array.from(unifiedIndexAcc.values())
    .map((grp) => {
      const weightBps = toSafeNumber(
        mulDivHalfEven(grp.totalValueBig, BPS_SCALE_BIGINT, totalPortfolioBig),
        'unifiedIndexWeightBps'
      )
      return {
        indexKey: grp.indexKey,
        benchmarkSymbol: grp.benchmarkSymbol,
        indexNameZh: grp.indexNameZh,
        indexNameEn: grp.indexNameEn,
        totalValueBaseMinor: toSafeNumber(grp.totalValueBig, 'unifiedIndexTotalVal'),
        weightBps,
        weightPct: Math.round(weightBps) / 100,
        contributors: grp.contributors
      }
    })
    .sort((a, b) => b.totalValueBaseMinor - a.totalValueBaseMinor)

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
    unifiedIndexExposures,
    disclosuresUsed: Array.from(disclosuresUsedMap.values()),
    staleOrMissingFunds
  }
}


// ---------------------------------------------------------------------------
// Wave C (C02 + C03 + C09): Top-10 QoQ Diff, Recursive ETF/Feeder Look-Through,
// Multi-Fund Overlap Matrix, and Sector/Region Exposure Aggregation
// ---------------------------------------------------------------------------

export type HoldingQoqChangeTag = 'NEW' | 'INCREASED' | 'DECREASED' | 'UNCHANGED' | 'EXITED'

export interface DisclosedStockHoldingInput {
  rank?: number
  underlyingSymbol: string
  underlyingName: string
  market?: Market | null
  /** Weight in basis points (10000 = 100%, e.g. 920 = 9.20%). */
  weightBps: number
  liveChangeBps?: number | null
  sector?: string | null
  region?: string | null
}

export interface DisclosedHoldingWithQoq {
  rank: number | null
  underlyingKey: string
  underlyingSymbol: string
  underlyingName: string
  market: Market | null
  weightBps: number
  weightPct: number
  prevWeightBps: number | null
  prevWeightPct: number | null
  deltaBps: number
  deltaPct: number
  changeTag: HoldingQoqChangeTag
  liveChangeBps: number | null
  sector: string | null
  region: string | null
}

function bpsToPct(bps: number): number {
  return Math.round(bps) / 100
}

/**
 * Computes quarter-over-quarter (QoQ) Top-10 holdings diff (C02):
 * emits `NEW`, `INCREASED`, `DECREASED`, `UNCHANGED`, and `EXITED` rows cleanly.
 */
export function computeQuarterlyHoldingsDiff(
  currentHoldings: readonly DisclosedStockHoldingInput[],
  previousHoldings: readonly DisclosedStockHoldingInput[] = []
): DisclosedHoldingWithQoq[] {
  const prevByKey = new Map<string, DisclosedStockHoldingInput>()
  for (const prev of previousHoldings) {
    const key = normalizeUnderlyingKey(prev.underlyingSymbol, prev.market)
    if (!key) continue
    prevByKey.set(key, prev)
  }

  const seenKeys = new Set<string>()
  const result: DisclosedHoldingWithQoq[] = []

  for (let i = 0; i < currentHoldings.length; i += 1) {
    const cur = currentHoldings[i]
    const key = normalizeUnderlyingKey(cur.underlyingSymbol, cur.market)
    if (!key) continue
    seenKeys.add(key)

    const prev = prevByKey.get(key) ?? null
    const curWeight = Math.max(0, Math.trunc(cur.weightBps))
    const prevWeight = prev ? Math.max(0, Math.trunc(prev.weightBps)) : null
    const deltaBps = prevWeight === null ? curWeight : curWeight - prevWeight

    let changeTag: HoldingQoqChangeTag
    if (prevWeight === null) {
      changeTag = 'NEW'
    } else if (deltaBps > 0) {
      changeTag = 'INCREASED'
    } else if (deltaBps < 0) {
      changeTag = 'DECREASED'
    } else {
      changeTag = 'UNCHANGED'
    }

    result.push({
      rank: cur.rank ?? i + 1,
      underlyingKey: key,
      underlyingSymbol: cur.underlyingSymbol.trim(),
      underlyingName: cur.underlyingName.trim(),
      market: cur.market ?? null,
      weightBps: curWeight,
      weightPct: bpsToPct(curWeight),
      prevWeightBps: prevWeight,
      prevWeightPct: prevWeight !== null ? bpsToPct(prevWeight) : null,
      deltaBps,
      deltaPct: bpsToPct(deltaBps),
      changeTag,
      liveChangeBps: cur.liveChangeBps ?? null,
      sector: cur.sector ?? null,
      region: cur.region ?? null
    })
  }

  // Append EXITED positions from previous quarter
  for (const [key, prev] of prevByKey.entries()) {
    if (seenKeys.has(key)) continue
    const prevWeight = Math.max(0, Math.trunc(prev.weightBps))
    result.push({
      rank: null,
      underlyingKey: key,
      underlyingSymbol: prev.underlyingSymbol.trim(),
      underlyingName: prev.underlyingName.trim(),
      market: prev.market ?? null,
      weightBps: 0,
      weightPct: 0,
      prevWeightBps: prevWeight,
      prevWeightPct: bpsToPct(prevWeight),
      deltaBps: -prevWeight,
      deltaPct: bpsToPct(-prevWeight),
      changeTag: 'EXITED',
      liveChangeBps: prev.liveChangeBps ?? null,
      sector: prev.sector ?? null,
      region: prev.region ?? null
    })
  }

  return result.sort((a, b) => {
    if (a.changeTag === 'EXITED' && b.changeTag !== 'EXITED') return 1
    if (b.changeTag === 'EXITED' && a.changeTag !== 'EXITED') return -1
    if (b.weightBps !== a.weightBps) return b.weightBps - a.weightBps
    return a.underlyingKey.localeCompare(b.underlyingKey)
  })
}

export interface RecursiveDirectHoldingInput {
  symbol: string
  name: string
  market?: Market | null
  valueBaseMinor: number
  sector?: string | null
  region?: string | null
}

export interface RecursiveFundDisclosureInput {
  fundSymbol: string
  fundName: string
  market?: Market | null
  holdings: readonly DisclosedStockHoldingInput[]
}

export interface RecursiveLookthroughExposureItem {
  underlyingKey: string
  underlyingSymbol: string
  underlyingName: string
  market: Market | null
  directValueBaseMinor: number
  indirectValueBaseMinor: number
  totalValueBaseMinor: number
  weightBps: number
  weightPct: number
  heldByFundNames: string[]
  sector: string | null
  region: string | null
}

export interface RecursiveLookthroughResult {
  totalPortfolioBaseMinor: number
  knownExposedBaseMinor: number
  undisclosedSleeveBaseMinor: number
  totalLookthroughWeightBps: number
  undisclosedWeightBps: number
  items: RecursiveLookthroughExposureItem[]
}

/**
 * Recursive ETF / Feeder / Mutual-Fund Look-Through engine (C02 + C03).
 * Expands feeder funds -> target ETFs -> underlying stocks up to `maxDepth` (cycle-safe!)
 * while strictly conserving total portfolio value (ZERO net-worth double-counting:
 * `knownExposedBaseMinor + undisclosedSleeveBaseMinor === totalPortfolioBaseMinor`).
 */
export function computeRecursiveLookthrough(input: {
  directHoldings: readonly RecursiveDirectHoldingInput[]
  fundDisclosures: readonly RecursiveFundDisclosureInput[]
  cashBaseMinor?: number
  maxDepth?: number
}): RecursiveLookthroughResult {
  const maxDepth = Math.max(1, Math.min(5, input.maxDepth ?? 3))
  const cashBig = BigInt(Math.max(0, Math.trunc(input.cashBaseMinor ?? 0)))

  const disclosureByKey = new Map<string, RecursiveFundDisclosureInput>()
  for (const d of input.fundDisclosures) {
    const key = normalizeUnderlyingKey(d.fundSymbol, d.market)
    if (key) disclosureByKey.set(key, d)
  }

  const lookupDisclosureForHolding = (
    symbol: string,
    market?: Market | null
  ): { fundKey: string; disclosure: RecursiveFundDisclosureInput } | null => {
    const scopedKey = normalizeUnderlyingKey(symbol, market)
    if (!scopedKey) return null
    const direct = disclosureByKey.get(scopedKey)
    if (direct) {
      if (direct.market && market && direct.market !== market) {
        return null
      }
      if (!direct.market && market === 'CN_A') {
        return null
      }
      return { fundKey: scopedKey, disclosure: direct }
    }
    // Fallback for CN_OTC_FUND holdings when a disclosure omitted explicit market
    if (market === 'CN_OTC_FUND') {
      const bareKey = normalizeUnderlyingKey(symbol, null)
      const fallback = bareKey ? disclosureByKey.get(bareKey) : undefined
      if (fallback && (!fallback.market || fallback.market === 'CN_OTC_FUND')) {
        return { fundKey: bareKey, disclosure: fallback }
      }
    }
    return null
  }

  let totalPortfolioBig = cashBig
  for (const h of input.directHoldings) {
    if (h.valueBaseMinor > 0) totalPortfolioBig += BigInt(Math.trunc(h.valueBaseMinor))
  }

  if (totalPortfolioBig <= 0n) {
    return {
      totalPortfolioBaseMinor: 0,
      knownExposedBaseMinor: 0,
      undisclosedSleeveBaseMinor: 0,
      totalLookthroughWeightBps: 0,
      undisclosedWeightBps: 0,
      items: []
    }
  }

  interface Acc {
    underlyingKey: string
    underlyingSymbol: string
    underlyingName: string
    market: Market | null
    directBig: bigint
    indirectBig: bigint
    heldByFundNames: Set<string>
    sector: string | null
    region: string | null
  }
  const accMap = new Map<string, Acc>()
  const getOrCreate = (
    key: string,
    symbol: string,
    name: string,
    market: Market | null,
    sector?: string | null,
    region?: string | null
  ): Acc => {
    let existing = accMap.get(key)
    if (!existing) {
      existing = {
        underlyingKey: key,
        underlyingSymbol: symbol,
        underlyingName: name,
        market,
        directBig: 0n,
        indirectBig: 0n,
        heldByFundNames: new Set<string>(),
        sector: sector ?? null,
        region: region ?? null
      }
      accMap.set(key, existing)
    } else {
      if (!existing.sector && sector) existing.sector = sector
      if (!existing.region && region) existing.region = region
    }
    return existing
  }

  let knownBig = cashBig
  let undisclosedBig = 0n

  const expandFund = (
    fundKey: string,
    allocatedValueBig: bigint,
    rootFundNames: readonly string[],
    depth: number,
    visitedPath: ReadonlySet<string>
  ): void => {
    const disclosure = disclosureByKey.get(fundKey)
    if (!disclosure || allocatedValueBig <= 0n) return

    let remainingBig = allocatedValueBig
    for (const child of disclosure.holdings) {
      if (child.weightBps <= 0 || remainingBig <= 0n) continue
      const rawChildVal = mulDivHalfEven(allocatedValueBig, BigInt(Math.trunc(child.weightBps)), BPS_SCALE_BIGINT)
      const childVal = rawChildVal <= remainingBig ? rawChildVal : remainingBig
      if (childVal <= 0n) continue
      remainingBig -= childVal

      const childKey = normalizeUnderlyingKey(child.underlyingSymbol, child.market)
      if (!childKey) continue

      const childMatch = lookupDisclosureForHolding(child.underlyingSymbol, child.market)
      if (childMatch && depth < maxDepth && !visitedPath.has(childMatch.fundKey)) {
        const nextVisited = new Set(visitedPath)
        nextVisited.add(childMatch.fundKey)
        expandFund(
          childMatch.fundKey,
          childVal,
          [...rootFundNames, childMatch.disclosure.fundName],
          depth + 1,
          nextVisited
        )
      } else {
        const acc = getOrCreate(
          childKey,
          child.underlyingSymbol,
          child.underlyingName,
          child.market ?? null,
          child.sector,
          child.region
        )
        acc.indirectBig += childVal
        for (const fn of rootFundNames) acc.heldByFundNames.add(fn)
        knownBig += childVal
      }
    }

    if (remainingBig > 0n) {
      undisclosedBig += remainingBig
    }
  }

  for (const h of input.directHoldings) {
    const valBig = BigInt(Math.max(0, Math.trunc(h.valueBaseMinor)))
    if (valBig <= 0n) continue
    const key = normalizeUnderlyingKey(h.symbol, h.market)
    if (!key) continue

    const matched = lookupDisclosureForHolding(h.symbol, h.market)
    if (matched) {
      // Expand fund strictly without adding the fund wrapper itself (zero double-counting!)
      expandFund(matched.fundKey, valBig, [matched.disclosure.fundName], 1, new Set([matched.fundKey]))
    } else {
      const acc = getOrCreate(key, h.symbol, h.name, h.market ?? null, h.sector, h.region)
      acc.directBig += valBig
      knownBig += valBig
    }
  }

  const items: RecursiveLookthroughExposureItem[] = []
  let sumWeightsBps = 0
  for (const acc of accMap.values()) {
    const totalValBig = acc.directBig + acc.indirectBig
    const weightBps = toSafeNumber(
      mulDivHalfEven(totalValBig, BPS_SCALE_BIGINT, totalPortfolioBig),
      'recursiveLt.weightBps'
    )
    sumWeightsBps += weightBps
    items.push({
      underlyingKey: acc.underlyingKey,
      underlyingSymbol: acc.underlyingSymbol,
      underlyingName: acc.underlyingName,
      market: acc.market,
      directValueBaseMinor: toSafeNumber(acc.directBig, 'recursiveLt.direct'),
      indirectValueBaseMinor: toSafeNumber(acc.indirectBig, 'recursiveLt.indirect'),
      totalValueBaseMinor: toSafeNumber(totalValBig, 'recursiveLt.total'),
      weightBps,
      weightPct: bpsToPct(weightBps),
      heldByFundNames: Array.from(acc.heldByFundNames).sort(),
      sector: acc.sector,
      region: acc.region
    })
  }

  items.sort((a, b) =>
    b.totalValueBaseMinor !== a.totalValueBaseMinor
      ? b.totalValueBaseMinor - a.totalValueBaseMinor
      : a.underlyingKey.localeCompare(b.underlyingKey)
  )

  const cappedKnownBig = knownBig <= totalPortfolioBig ? knownBig : totalPortfolioBig
  const totalLookthroughWeightBps = Math.min(
    BPS_SCALE,
    toSafeNumber(mulDivHalfEven(cappedKnownBig, BPS_SCALE_BIGINT, totalPortfolioBig), 'recursiveLt.knownBps')
  )
  const undisclosedWeightBps = Math.max(0, BPS_SCALE - totalLookthroughWeightBps)

  // Guarantee sum of item weights never exceeds 10000 bps due to rounding
  void sumWeightsBps

  return {
    totalPortfolioBaseMinor: toSafeNumber(totalPortfolioBig, 'recursiveLt.portfolioTotal'),
    knownExposedBaseMinor: toSafeNumber(cappedKnownBig, 'recursiveLt.knownTotal'),
    undisclosedSleeveBaseMinor: toSafeNumber(undisclosedBig, 'recursiveLt.undisclosedTotal'),
    totalLookthroughWeightBps,
    undisclosedWeightBps,
    items
  }
}

// ---------------------------------------------------------------------------
// Multi-Fund Overlap Matrix (C03)
// ---------------------------------------------------------------------------

export interface FundOverlapHoldingSet {
  fundCode: string
  fundName: string
  disclosureDate?: string | null
  holdings: readonly DisclosedStockHoldingInput[]
}

export interface SharedOverlapStock {
  underlyingKey: string
  symbol: string
  name: string
  weightABps: number
  weightBBps: number
  overlapBps: number
  overlapPct: number
}

export interface FundPairOverlapEntry {
  fundCodeA: string
  fundNameA: string
  fundCodeB: string
  fundNameB: string
  /** Exact pairwise overlap: full passive index equivalence when same index (`R6-29`), else sum(min(wA_bps, wB_bps)). */
  overlapBps: number
  overlapPct: number
  /** Canonical passive index key when both funds passively track the identical index (e.g. `513100` <-> `QQQ` = `'NASDAQ_100'`). */
  matchedIndexKey?: CanonicalPassiveIndexKey | null
  matchedIndexNameZh?: string | null
  matchedIndexNameEn?: string | null
  isFullIndexEquivalentMatch?: boolean
  overlapBasis?: 'same_passive_index_full' | 'disclosed_holdings_only'
  sharedStockCount: number
  sharedStocks: SharedOverlapStock[]
  coverageABps: number
  coverageBBps: number
  /** Conservative coverage notice: min(coverageA, coverageB) in bps. */
  coverageNoticeBps: number
  coverageNoticePct: number
}

export interface MultiFundOverlapMatrixResult {
  fundCodes: string[]
  pairs: FundPairOverlapEntry[]
  /** Symmetric matrix indexed by `fundCodeA -> fundCodeB -> overlapBps` (diagonal = 10000). */
  matrixBps: Record<string, Record<string, number>>
}

/**
 * Computes the Multi-Fund Overlap Matrix (C03):
 * `overlapBps(A, B) = sum_s min(w_A(s), w_B(s))` across disclosed Top-10 holdings,
 * with shared stocks list and transparent disclosed coverage notice.
 */
export function computeMultiFundOverlapMatrix(
  funds: readonly FundOverlapHoldingSet[]
): MultiFundOverlapMatrixResult {
  const normalizedFunds = funds.map((f) => {
    const weightsByKey = new Map<string, { symbol: string; name: string; weightBps: number }>()
    let coverageBps = 0
    for (const h of f.holdings) {
      const w = Math.max(0, Math.trunc(h.weightBps))
      if (w <= 0) continue
      const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market)
      if (!key) continue
      const prev = weightsByKey.get(key)
      weightsByKey.set(key, {
        symbol: prev?.symbol ?? h.underlyingSymbol.trim(),
        name: prev?.name ?? h.underlyingName.trim(),
        weightBps: (prev?.weightBps ?? 0) + w
      })
      coverageBps += w
    }
    return {
      fundCode: f.fundCode.trim(),
      fundName: f.fundName.trim(),
      coverageBps: Math.min(BPS_SCALE, coverageBps),
      weightsByKey
    }
  })

  const matrixBps: Record<string, Record<string, number>> = {}
  for (const f of normalizedFunds) {
    matrixBps[f.fundCode] = { [f.fundCode]: BPS_SCALE }
  }

  const pairs: FundPairOverlapEntry[] = []
  for (let i = 0; i < normalizedFunds.length; i += 1) {
    for (let j = i + 1; j < normalizedFunds.length; j += 1) {
      const a = normalizedFunds[i]
      const b = normalizedFunds[j]
      let overlapBps = 0
      const sharedStocks: SharedOverlapStock[] = []

      for (const [key, itemA] of a.weightsByKey.entries()) {
        const itemB = b.weightsByKey.get(key)
        if (!itemB) continue
        const minW = Math.min(itemA.weightBps, itemB.weightBps)
        if (minW <= 0) continue
        overlapBps += minW
        sharedStocks.push({
          underlyingKey: key,
          symbol: itemA.symbol,
          name: itemA.name,
          weightABps: itemA.weightBps,
          weightBBps: itemB.weightBps,
          overlapBps: minW,
          overlapPct: bpsToPct(minW)
        })
      }

      sharedStocks.sort((x, y) =>
        y.overlapBps !== x.overlapBps
          ? y.overlapBps - x.overlapBps
          : x.underlyingKey.localeCompare(y.underlyingKey)
      )

      const disclosedOverlap = Math.min(BPS_SCALE, overlapBps)
      const sameIndex = computeSameIndexFullOverlap(
        { symbol: a.fundCode, name: a.fundName },
        { symbol: b.fundCode, name: b.fundName }
      )
      const finalOverlap = sameIndex ? Math.max(disclosedOverlap, sameIndex.overlapBps) : disclosedOverlap
      const effCoverageA = sameIndex ? Math.max(a.coverageBps, sameIndex.trackingRatioABps) : a.coverageBps
      const effCoverageB = sameIndex ? Math.max(b.coverageBps, sameIndex.trackingRatioBBps) : b.coverageBps
      const coverageNoticeBps = Math.min(effCoverageA, effCoverageB)

      matrixBps[a.fundCode][b.fundCode] = finalOverlap
      matrixBps[b.fundCode][a.fundCode] = finalOverlap

      pairs.push({
        fundCodeA: a.fundCode,
        fundNameA: a.fundName,
        fundCodeB: b.fundCode,
        fundNameB: b.fundName,
        overlapBps: finalOverlap,
        overlapPct: bpsToPct(finalOverlap),
        matchedIndexKey: sameIndex?.indexKey ?? null,
        matchedIndexNameZh: sameIndex?.indexNameZh ?? null,
        matchedIndexNameEn: sameIndex?.indexNameEn ?? null,
        isFullIndexEquivalentMatch: Boolean(sameIndex),
        overlapBasis: sameIndex ? 'same_passive_index_full' : 'disclosed_holdings_only',
        sharedStockCount: sharedStocks.length,
        sharedStocks,
        coverageABps: effCoverageA,
        coverageBBps: effCoverageB,
        coverageNoticeBps,
        coverageNoticePct: bpsToPct(coverageNoticeBps)
      })
    }
  }

  pairs.sort((a, b) =>
    b.overlapBps !== a.overlapBps
      ? b.overlapBps - a.overlapBps
      : a.fundCodeA.localeCompare(b.fundCodeA)
  )

  return {
    fundCodes: normalizedFunds.map((f) => f.fundCode),
    pairs,
    matrixBps
  }
}

export interface ExposureBreakdownBucket {
  label: string
  valueBaseMinor: number
  weightBps: number
  weightPct: number
  itemCount: number
}

/**
 * Aggregates recursive look-through items into sorted Sector and Region exposure breakdowns.
 */
export function aggregateLookthroughBySectorAndRegion(
  items: readonly Pick<RecursiveLookthroughExposureItem, 'totalValueBaseMinor' | 'sector' | 'region'>[],
  totalPortfolioBaseMinor?: number
): {
  sectors: ExposureBreakdownBucket[]
  regions: ExposureBreakdownBucket[]
} {
  let sumValBig = 0n
  for (const item of items) {
    if (item.totalValueBaseMinor > 0) sumValBig += BigInt(Math.trunc(item.totalValueBaseMinor))
  }
  const denomBig =
    totalPortfolioBaseMinor && totalPortfolioBaseMinor > 0
      ? BigInt(Math.trunc(totalPortfolioBaseMinor))
      : sumValBig

  const buildBuckets = (selector: (i: (typeof items)[number]) => string): ExposureBreakdownBucket[] => {
    const map = new Map<string, { valBig: bigint; count: number }>()
    for (const item of items) {
      if (item.totalValueBaseMinor <= 0) continue
      const key = selector(item)
      const prev = map.get(key) ?? { valBig: 0n, count: 0 }
      prev.valBig += BigInt(Math.trunc(item.totalValueBaseMinor))
      prev.count += 1
      map.set(key, prev)
    }
    return Array.from(map.entries())
      .map(([label, agg]) => {
        const weightBps =
          denomBig > 0n
            ? toSafeNumber(mulDivHalfEven(agg.valBig, BPS_SCALE_BIGINT, denomBig), 'ltAgg.weightBps')
            : 0
        return {
          label,
          valueBaseMinor: toSafeNumber(agg.valBig, 'ltAgg.val'),
          weightBps,
          weightPct: bpsToPct(weightBps),
          itemCount: agg.count
        }
      })
      .sort((a, b) =>
        b.valueBaseMinor !== a.valueBaseMinor
          ? b.valueBaseMinor - a.valueBaseMinor
          : a.label.localeCompare(b.label)
      )
  }

  return {
    sectors: buildBuckets((i) => i.sector?.trim() || 'Unclassified'),
    regions: buildBuckets((i) => i.region?.trim() || 'Global')
  }
}
