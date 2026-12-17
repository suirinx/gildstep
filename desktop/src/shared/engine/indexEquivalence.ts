// Canonical Passive Index-Equivalence Resolver (Round 6 Addendum #2 — R6-29).
// Recognizes passive index ETFs and index feeder funds tracking identical underlying indices
// (e.g. `513100` 国泰纳斯达克100ETF <-> `QQQ` <-> `270042`/`016532` 联接基金) so portfolio
// look-through and multi-fund overlap reflect TRUE full-index equivalence instead of being
// truncated to Q1/Q3 Top-10 disclosures (~42%).
//
// STRICT EXCLUSION SAFETY:
// - NEVER classifies active stock-pickers (`017436`/`017437` 华宝纳斯达克精选, 混合, 成长, 先锋, 增强).
// - NEVER classifies leveraged/inverse funds (`TQQQ`, `SQQQ`, `SOXL`, `2x`, `3x`, 杠杆, 反向).
// - NEVER classifies equal-weight/covered-call funds (`096001` 大成标普500等权重, `RSP`, `QYLD`, `JEPQ`).
// - NEVER classifies gold-miner equity funds (`GDX`, `GDXJ`, 黄金股) as physical gold spot!
//
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

export type CanonicalPassiveIndexKey =
  | 'NASDAQ_100'
  | 'SP_500'
  | 'CSI_300'
  | 'HANG_SENG_TECH'
  | 'NASDAQ_TECH_NDXT'
  | 'SP_INFO_TECH'
  | 'CHINA_INTERNET_50'
  | 'GOLD_SPOT'

export type PassiveFundVehicleKind = 'etf' | 'feeder_or_otc_index'

export interface PassiveIndexFamilyMeta {
  readonly indexKey: CanonicalPassiveIndexKey
  readonly benchmarkSymbol: string
  readonly indexNameZh: string
  readonly indexNameEn: string
  readonly region: string
  readonly sector: string
}

export interface PassiveIndexEquivalenceMatch extends PassiveIndexFamilyMeta {
  readonly vehicleKind: PassiveFundVehicleKind
  /** Effective passive index tracking ratio in bps (10_000 for direct ETFs; ~9_500 for OTC feeders). */
  readonly equityTrackingRatioBps: number
  readonly matchedBy: 'verified_symbol' | 'passive_name_rule'
}

export const PASSIVE_INDEX_FAMILIES: Readonly<Record<CanonicalPassiveIndexKey, PassiveIndexFamilyMeta>> = {
  NASDAQ_100: {
    indexKey: 'NASDAQ_100',
    benchmarkSymbol: '^NDX',
    indexNameZh: '纳斯达克100指数',
    indexNameEn: 'Nasdaq-100 Index',
    region: 'United States',
    sector: 'Technology & Broad Equity'
  },
  SP_500: {
    indexKey: 'SP_500',
    benchmarkSymbol: '^GSPC',
    indexNameZh: '标普500指数',
    indexNameEn: 'S&P 500 Index',
    region: 'United States',
    sector: 'Broad US Equity'
  },
  CSI_300: {
    indexKey: 'CSI_300',
    benchmarkSymbol: '000300.SS',
    indexNameZh: '沪深300指数',
    indexNameEn: 'CSI 300 Index',
    region: 'Mainland China',
    sector: 'Broad China Equity'
  },
  HANG_SENG_TECH: {
    indexKey: 'HANG_SENG_TECH',
    benchmarkSymbol: '^HSTECH',
    indexNameZh: '恒生科技指数',
    indexNameEn: 'Hang Seng Tech Index',
    region: 'Hong Kong',
    sector: 'Hong Kong Tech'
  },
  NASDAQ_TECH_NDXT: {
    indexKey: 'NASDAQ_TECH_NDXT',
    benchmarkSymbol: '^NDXT',
    indexNameZh: '纳斯达克科技市值加权指数',
    indexNameEn: 'Nasdaq-100 Technology Sector Index',
    region: 'United States',
    sector: 'Technology'
  },
  SP_INFO_TECH: {
    indexKey: 'SP_INFO_TECH',
    benchmarkSymbol: 'XLK',
    indexNameZh: '标普500信息科技指数',
    indexNameEn: 'S&P 500 Information Technology Index',
    region: 'United States',
    sector: 'Technology'
  },
  CHINA_INTERNET_50: {
    indexKey: 'CHINA_INTERNET_50',
    benchmarkSymbol: 'KWEB',
    indexNameZh: '中证海外中国互联网50指数',
    indexNameEn: 'CSI Overseas China Internet Index',
    region: 'Hong Kong',
    sector: 'China Internet'
  },
  GOLD_SPOT: {
    indexKey: 'GOLD_SPOT',
    benchmarkSymbol: 'XAUUSD',
    indexNameZh: '黄金现货',
    indexNameEn: 'Physical Gold Spot',
    region: 'Global',
    sector: 'Commodities & Gold'
  }
}

export const DEFAULT_ETF_TRACKING_RATIO_BPS = 10_000 as const
export const DEFAULT_FEEDER_TRACKING_RATIO_BPS = 9_500 as const

/** Explicitly excluded active, equal-weight, leveraged, inverse, covered-call, and miner symbols. */
const EXPLICIT_EXCLUDED_SYMBOLS: ReadonlySet<string> = new Set([
  // Active QDII equity funds (NOT passive Nasdaq-100 index trackers!)
  '017436',
  '017437',
  // Equal-weight S&P 500 (NOT cap-weighted S&P 500!)
  '096001',
  'RSP',
  'QQEW',
  'QQQE',
  // Leveraged / Inverse / Covered-Call ETFs
  'TQQQ',
  'SQQQ',
  'QLD',
  'QID',
  'SOXL',
  'SOXS',
  'SPXL',
  'UPRO',
  'SPXU',
  'SDS',
  'SH',
  'QYLD',
  'XYLD',
  'JEPQ',
  'JEPI',
  'FNGU',
  'FNGD',
  // Gold miner equities & theme FOF (NOT physical gold spot!)
  'GDX',
  'GDXJ',
  '517520',
  '161116'
])

const VERIFIED_SYMBOL_MAP: ReadonlyMap<
  string,
  { indexKey: CanonicalPassiveIndexKey; vehicleKind: PassiveFundVehicleKind }
> = new Map([
  // NASDAQ_100 Direct ETFs (100% / 10_000 bps)
  ['QQQ', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['QQQM', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['513100', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['159941', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['513110', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['513300', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['513390', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['159632', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['159501', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['159659', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  ['159660', { indexKey: 'NASDAQ_100', vehicleKind: 'etf' }],
  // NASDAQ_100 Passive Feeders / OTC Index Funds (~95% / 9_500 bps)
  ['270042', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['006479', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['000055', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['016532', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['016533', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['161130', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['012870', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['015299', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['015300', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['016055', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['016057', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['040046', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['160213', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['019172', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['016452', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['016453', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['018043', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['019547', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['000834', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['008971', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],
  ['019525', { indexKey: 'NASDAQ_100', vehicleKind: 'feeder_or_otc_index' }],

  // SP_500 Direct ETFs (100% / 10_000 bps)
  ['SPY', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  ['VOO', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  ['IVV', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  ['SPLG', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  ['513500', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  ['159612', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  ['159655', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  ['513650', { indexKey: 'SP_500', vehicleKind: 'etf' }],
  // SP_500 Passive Feeders / OTC Index Funds (~95% / 9_500 bps)
  ['050025', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],
  ['006075', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],
  ['161125', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],
  ['017641', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],
  ['019305', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],
  ['017643', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],
  ['018064', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],
  ['017028', { indexKey: 'SP_500', vehicleKind: 'feeder_or_otc_index' }],

  // CSI_300 Direct ETFs
  ['510300', { indexKey: 'CSI_300', vehicleKind: 'etf' }],
  ['510330', { indexKey: 'CSI_300', vehicleKind: 'etf' }],
  ['159919', { indexKey: 'CSI_300', vehicleKind: 'etf' }],
  ['510310', { indexKey: 'CSI_300', vehicleKind: 'etf' }],

  // HANG_SENG_TECH
  ['513180', { indexKey: 'HANG_SENG_TECH', vehicleKind: 'etf' }],
  ['513130', { indexKey: 'HANG_SENG_TECH', vehicleKind: 'etf' }],
  ['159740', { indexKey: 'HANG_SENG_TECH', vehicleKind: 'etf' }],
  ['03033', { indexKey: 'HANG_SENG_TECH', vehicleKind: 'etf' }],
  ['3033', { indexKey: 'HANG_SENG_TECH', vehicleKind: 'etf' }],
  ['012348', { indexKey: 'HANG_SENG_TECH', vehicleKind: 'feeder_or_otc_index' }],
  ['013402', { indexKey: 'HANG_SENG_TECH', vehicleKind: 'feeder_or_otc_index' }],

  // NASDAQ_TECH_NDXT
  ['159509', { indexKey: 'NASDAQ_TECH_NDXT', vehicleKind: 'etf' }],
  ['017091', { indexKey: 'NASDAQ_TECH_NDXT', vehicleKind: 'feeder_or_otc_index' }],
  ['017093', { indexKey: 'NASDAQ_TECH_NDXT', vehicleKind: 'feeder_or_otc_index' }],
  ['019118', { indexKey: 'NASDAQ_TECH_NDXT', vehicleKind: 'feeder_or_otc_index' }],

  // SP_INFO_TECH
  ['XLK', { indexKey: 'SP_INFO_TECH', vehicleKind: 'etf' }],
  ['161128', { indexKey: 'SP_INFO_TECH', vehicleKind: 'feeder_or_otc_index' }],
  ['012868', { indexKey: 'SP_INFO_TECH', vehicleKind: 'feeder_or_otc_index' }],

  // CHINA_INTERNET_50
  ['KWEB', { indexKey: 'CHINA_INTERNET_50', vehicleKind: 'etf' }],
  ['513050', { indexKey: 'CHINA_INTERNET_50', vehicleKind: 'etf' }],
  ['159605', { indexKey: 'CHINA_INTERNET_50', vehicleKind: 'etf' }],
  ['006327', { indexKey: 'CHINA_INTERNET_50', vehicleKind: 'feeder_or_otc_index' }],
  ['006328', { indexKey: 'CHINA_INTERNET_50', vehicleKind: 'feeder_or_otc_index' }],
  ['164906', { indexKey: 'CHINA_INTERNET_50', vehicleKind: 'feeder_or_otc_index' }],

  // GOLD_SPOT (Physical Gold ETFs & Feeders ONLY — NEVER gold miners!)
  ['GLD', { indexKey: 'GOLD_SPOT', vehicleKind: 'etf' }],
  ['IAU', { indexKey: 'GOLD_SPOT', vehicleKind: 'etf' }],
  ['GLDM', { indexKey: 'GOLD_SPOT', vehicleKind: 'etf' }],
  ['518880', { indexKey: 'GOLD_SPOT', vehicleKind: 'etf' }],
  ['518800', { indexKey: 'GOLD_SPOT', vehicleKind: 'etf' }],
  ['159934', { indexKey: 'GOLD_SPOT', vehicleKind: 'etf' }],
  ['159937', { indexKey: 'GOLD_SPOT', vehicleKind: 'etf' }],
  ['000216', { indexKey: 'GOLD_SPOT', vehicleKind: 'feeder_or_otc_index' }],
  ['000217', { indexKey: 'GOLD_SPOT', vehicleKind: 'feeder_or_otc_index' }],
  ['000307', { indexKey: 'GOLD_SPOT', vehicleKind: 'feeder_or_otc_index' }]
])

const EXCLUDED_NAME_RE =
  /精选|先锋|成长|混合|灵活|增强|主动|优选|价值|主题|等权|等权重|equal\s*weight|leveraged|inverse|ultra|short|covered\s*call|备兑|杠杆|反向|做空|两倍|三倍|2x|3x|-1x|-2x|-3x|黄金股|矿业|金矿|miner/i

function normalizeSymbolKey(rawSymbol: string): string {
  const clean = rawSymbol.trim().toUpperCase().replace(/\s+/g, '')
  if (!clean) return ''
  const stripped = clean.replace(/\.(SH|SS|SZ|BJ|HK|US|OF)$/i, '')
  const cnPrefixed = /^(?:SH|SZ|BJ)(\d{6})$/.exec(stripped)
  if (cnPrefixed) return cnPrefixed[1]
  const hkPrefixed = /^HK(\d{1,5})$/.exec(stripped)
  if (hkPrefixed) return hkPrefixed[1].padStart(5, '0')
  return stripped
}

/**
 * Resolves whether a fund/ETF belongs to a canonical passive index family for full index-equivalence
 * look-through & overlap (`R6-29`). Returns `null` for active funds, equal-weight, leveraged, or unknown funds!
 */
export function resolvePassiveIndexEquivalence(input: {
  symbol: string
  name?: string | null
  /** Optional disclosed target ETF / equity tracking ratio in bps (e.g. 9480 = 94.80%). */
  disclosedTrackingRatioBps?: number | null
}): PassiveIndexEquivalenceMatch | null {
  const sym = normalizeSymbolKey(input.symbol)
  if (!sym) return null

  if (EXPLICIT_EXCLUDED_SYMBOLS.has(sym)) {
    return null
  }

  const verified = VERIFIED_SYMBOL_MAP.get(sym)
  if (verified) {
    const family = PASSIVE_INDEX_FAMILIES[verified.indexKey]
    const defaultRatio =
      verified.vehicleKind === 'etf'
        ? DEFAULT_ETF_TRACKING_RATIO_BPS
        : DEFAULT_FEEDER_TRACKING_RATIO_BPS
    const effectiveRatio =
      typeof input.disclosedTrackingRatioBps === 'number' &&
      Number.isFinite(input.disclosedTrackingRatioBps) &&
      input.disclosedTrackingRatioBps > 0 &&
      input.disclosedTrackingRatioBps <= 10_000
        ? Math.trunc(input.disclosedTrackingRatioBps)
        : defaultRatio
    return {
      ...family,
      vehicleKind: verified.vehicleKind,
      equityTrackingRatioBps: effectiveRatio,
      matchedBy: 'verified_symbol'
    }
  }

  const name = (input.name ?? '').trim()
  if (!name) return null

  // Strictly block active, equal-weight, leveraged, inverse, covered-call, and miner funds!
  if (EXCLUDED_NAME_RE.test(name)) {
    return null
  }

  // Must carry explicit passive tracker semantics (`ETF`, `联接`, `指数`, `Index`, `Feeder`)
  const isFeeder = /联接|feeder/i.test(name)
  const isEtfDirect = /\betf\b/i.test(name) && !isFeeder
  const isIndexFund = /指数|\bindex\b/i.test(name)
  if (!isFeeder && !isEtfDirect && !isIndexFund) {
    return null
  }

  const vehicleKind: PassiveFundVehicleKind = isEtfDirect ? 'etf' : 'feeder_or_otc_index'
  const defaultRatio =
    vehicleKind === 'etf' ? DEFAULT_ETF_TRACKING_RATIO_BPS : DEFAULT_FEEDER_TRACKING_RATIO_BPS
  const effectiveRatio =
    typeof input.disclosedTrackingRatioBps === 'number' &&
    Number.isFinite(input.disclosedTrackingRatioBps) &&
    input.disclosedTrackingRatioBps > 0 &&
    input.disclosedTrackingRatioBps <= 10_000
      ? Math.trunc(input.disclosedTrackingRatioBps)
      : defaultRatio

  const matchFamily = (indexKey: CanonicalPassiveIndexKey): PassiveIndexEquivalenceMatch => ({
    ...PASSIVE_INDEX_FAMILIES[indexKey],
    vehicleKind,
    equityTrackingRatioBps: effectiveRatio,
    matchedBy: 'passive_name_rule'
  })

  if (/(纳斯达克科技|纳指科技|nasdaq\s*tech)/i.test(name)) {
    return matchFamily('NASDAQ_TECH_NDXT')
  }
  if (/(纳斯达克\s*100|纳指\s*100|nasdaq[\s-]*100)/i.test(name)) {
    return matchFamily('NASDAQ_100')
  }
  if (/(标普信息科技|标普500信息科技|s&p\s*(?:500\s*)?info(?:rmation)?\s*tech)/i.test(name)) {
    return matchFamily('SP_INFO_TECH')
  }
  if (/(标普\s*500|s&p\s*500)/i.test(name)) {
    return matchFamily('SP_500')
  }
  if (/(沪深\s*300|csi\s*300)/i.test(name)) {
    return matchFamily('CSI_300')
  }
  if (/(恒生科技|hang\s*seng\s*tech)/i.test(name)) {
    return matchFamily('HANG_SENG_TECH')
  }
  if (/(海外中国互联网|海外互联网\s*50|china\s*internet)/i.test(name)) {
    return matchFamily('CHINA_INTERNET_50')
  }
  if (/(黄金\s*etf|gold\s*(?:etf|trust|shares))/i.test(name)) {
    return matchFamily('GOLD_SPOT')
  }

  return null
}

/**
 * Computes full index-equivalent overlap in bps when two funds track the SAME canonical passive index.
 * Returns `null` if either fund is not passive or if they track different indices.
 */
export function computeSameIndexFullOverlap(
  fundA: { symbol: string; name?: string | null; disclosedTrackingRatioBps?: number | null },
  fundB: { symbol: string; name?: string | null; disclosedTrackingRatioBps?: number | null }
): {
  indexKey: CanonicalPassiveIndexKey
  indexNameZh: string
  indexNameEn: string
  overlapBps: number
  trackingRatioABps: number
  trackingRatioBBps: number
} | null {
  const eqA = resolvePassiveIndexEquivalence(fundA)
  const eqB = resolvePassiveIndexEquivalence(fundB)
  if (!eqA || !eqB || eqA.indexKey !== eqB.indexKey) {
    return null
  }
  return {
    indexKey: eqA.indexKey,
    indexNameZh: eqA.indexNameZh,
    indexNameEn: eqA.indexNameEn,
    overlapBps: Math.min(eqA.equityTrackingRatioBps, eqB.equityTrackingRatioBps),
    trackingRatioABps: eqA.equityTrackingRatioBps,
    trackingRatioBBps: eqB.equityTrackingRatioBps
  }
}
