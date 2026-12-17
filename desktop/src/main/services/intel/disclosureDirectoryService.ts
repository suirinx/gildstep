// Unified 13F Institutions (22 Flagship + Custom CIK), Form 4 Executives,
// Congress PTR Directory & Disclosure Update Watcher Service (Round 5 Batches 3-5 Foundation).
//
// Strictly routes all SEC EDGAR & official public disclosure fetches through `MarketIntelPolicy`
// with compliant `SEC_EDGAR_USER_AGENT` (contact email required by SEC fair-access policy) and XXE protection (`assertSafeXmlNoDtd`).
// Strictly reuses `parseSec13fInfoTableXml` / `assertSafeXmlNoDtd` from `shared/engine/intel.ts`.

import {
  createCredibilityMetadata,
  createUnavailableCredibility,
  type DataCredibilityMetadata
} from '../../../shared/engine/dataCredibility'
import {
  assertSafeXmlNoDtd,
  parseSec13fInfoTableXml,
  stripHtmlToPlainText
} from '../../../shared/engine/intel'
import { normalizeUnderlyingKey } from '../../../shared/engine/lookthrough'
import { SEC_EDGAR_USER_AGENT } from '../../appVersion'
import type { FundDisclosureRepository } from '../../db/repositories/fundDisclosureRepo'
import { createPolicyScopedFetch, type PolicyFetchFn } from '../sync/NetworkPolicies'

export type InstitutionStyleGroup =
  | 'long_term_value'
  | 'growth'
  | 'macro_multi_strategy'
  | 'quant_other'

export interface Flagship13fInstitutionEntry {
  id: string
  cik: string // 10-digit zero-padded SEC CIK
  displayNameZh: string
  displayNameEn: string
  managerZh: string
  managerEn: string
  style: InstitutionStyleGroup
  noteZh?: string
  noteEn?: string
  isCustom?: boolean
  secSubmissionsUrl: string
}

function padCik10(rawCik: string): string {
  const digits = rawCik.replace(/\D/g, '')
  if (!digits) {
    throw new Error(`Invalid SEC CIK "${rawCik}": expected numeric digits`)
  }
  return digits.replace(/^0+/, '').padStart(10, '0')
}

function makeInstitution(
  id: string,
  cik: string,
  displayNameZh: string,
  displayNameEn: string,
  managerZh: string,
  managerEn: string,
  style: InstitutionStyleGroup,
  noteZh?: string,
  noteEn?: string,
  isCustom = false
): Flagship13fInstitutionEntry {
  const padded = padCik10(cik)
  return {
    id,
    cik: padded,
    displayNameZh,
    displayNameEn,
    managerZh,
    managerEn,
    style,
    ...(noteZh ? { noteZh } : {}),
    ...(noteEn ? { noteEn } : {}),
    isCustom,
    secSubmissionsUrl: `https://data.sec.gov/submissions/CIK${padded}.json`
  }
}

/**
 * 22 live-verified active SEC Form 13F-HR flagship institutions across 4 investment styles
 * (Round 6 verified canonical CIKs: Oriental Harbor 0002046333, Greenwoods 0001848138, HHLR 0001762304, etc.).
 */
export const FLAGSHIP_13F_INSTITUTIONS: readonly Flagship13fInstitutionEntry[] = [
  // ---- Long-Term Value (7) ----
  makeInstitution('inst-berkshire', '0001067983', '伯克希尔·哈撒韦', 'Berkshire Hathaway', '沃伦·巴菲特', 'Warren Buffett', 'long_term_value', '超长期护城河与现金流价值投资标杆。', 'Flagship long-term value compounder.'),
  makeInstitution('inst-himalaya', '0001709323', '喜马拉雅资本', 'Himalaya Capital Management', '李录', 'Li Lu', 'long_term_value', '深度基本面与集中持股价值投资。', 'Concentrated deep-value compounder.'),
  makeInstitution('inst-hh-intl', '0001759760', 'H&H 国际投资', 'H&H International Investment', '段永平', 'Duan Yongping', 'long_term_value', '长期聚焦优质商业模式与现金流龙头。', 'Long-term concentrated quality compounding.'),
  makeInstitution('inst-baupost', '0001061768', '鲍波斯特集团', 'The Baupost Group', '塞思·卡拉曼', 'Seth Klarman', 'long_term_value', '安全边际导向的价值与困境资产投资。', 'Margin-of-safety value investing.'),
  makeInstitution('inst-oaktree', '0000949509', '橡树资本', 'Oaktree Capital Management', '霍华德·马克斯', 'Howard Marks', 'long_term_value', '周期逆向思维与信用/困境资产专家。', 'Cycle-aware contrarian credit & value leader.'),
  makeInstitution('inst-daily-journal', '0000783412', '每日期刊公司', 'Daily Journal Corp', '查理·芒格遗产组合', 'Charlie Munger Legacy', 'long_term_value', '高度集中、超低换手的经典价值组合。', 'Ultra-concentrated low-turnover value portfolio.'),
  makeInstitution('inst-pershing', '0001336528', '潘兴广场资本', 'Pershing Square Capital Management', '比尔·阿克曼', 'Bill Ackman', 'long_term_value', '高度集中优质大型消费与科技龙头。', 'Concentrated quality activist portfolio.'),

  // ---- Growth (6) ----
  makeInstitution('inst-oriental-harbor', '0002046333', '东方港湾海外基金', 'Oriental Harbor Investment Master Fund', '但斌', 'Dan Bin', 'growth', '聚焦 AI 算力与全球科技龙头成长投资。', 'Global AI infrastructure & secular tech growth.'),
  makeInstitution('inst-greenwoods', '0001848138', '景林资产管理', 'Greenwoods Asset Management', '蒋锦志团队', 'Greenwoods Team', 'growth', '深度基本面研究驱动的全球及中国龙头投资。', 'Fundamental research-driven global & China leaders.'),
  makeInstitution('inst-hhlr', '0001762304', '高瓴 HHLR', 'HHLR Advisors (Hillhouse)', '张磊团队', 'HHLR Team', 'growth', '聚焦科技、医疗与全球创新龙头企业。', 'Technology, healthcare & global innovation leaders.'),
  makeInstitution('inst-baillie-gifford', '0001088875', '柏基投资', 'Baillie Gifford & Co', '柏基投资团队', 'Baillie Gifford', 'growth', '十年周期全球创新成长股长期持有者。', 'Long-horizon global innovation growth.'),
  makeInstitution('inst-coatue', '0001135730', '科图管理', 'Coatue Management', '菲利普·拉方特', 'Philippe Laffont', 'growth', '科技与半导体产业链深度研究基金。', 'Technology & semiconductor growth fund.'),
  makeInstitution('inst-ark', '0001697748', '方舟投资', 'ARK Investment Management', '凯西·伍德', 'Cathie Wood', 'growth', '聚焦人工智能、机器人与颠覆式科技。', 'Disruptive innovation & AI growth.'),

  // ---- Macro & Multi-Strategy (5) ----
  makeInstitution('inst-bridgewater', '0001350694', '桥水基金', 'Bridgewater Associates', '桥水投委会', 'Bridgewater Team', 'macro_multi_strategy', '全天候宏观资产配置与跨市场轮动。', 'All-Weather macro allocation leader.'),
  makeInstitution('inst-duquesne', '0001536411', '杜肯家族办公室', 'Duquesne Family Office', '斯坦利·德鲁肯米勒', 'Stanley Druckenmiller', 'macro_multi_strategy', '灵活宏观趋势与 AI 科技龙头配置。', 'Flexible macro & secular tech trends.'),
  makeInstitution('inst-appaloosa', '0001656456', '阿帕卢萨管理', 'Appaloosa Management', '大卫·泰珀', 'David Tepper', 'macro_multi_strategy', '全球科技与跨市场事件驱动周期配置。', 'Event-driven & global tech macro.'),
  makeInstitution('inst-third-point', '0001040273', '第三点基金', 'Third Point LLC', '丹尼尔·勒布', 'Daniel Loeb', 'macro_multi_strategy', '事件驱动、科技与信用多策略投资。', 'Event-driven equity & credit.'),
  makeInstitution('inst-soros', '0001029160', '索罗斯基金管理', 'Soros Fund Management', '索罗斯基金团队', 'Soros Fund Team', 'macro_multi_strategy', '全球宏观与事件驱动多策略配置。', 'Global macro & opportunistic multi-asset.'),

  // ---- Quant & Other (4) ----
  makeInstitution('inst-renaissance', '0001037389', '文艺复兴科技', 'Renaissance Technologies', '文艺复兴量化团队', 'Renaissance Quant Team', 'quant_other', '全球量化统计套利与系统化选股先锋。', 'Systematic quantitative equity pioneer.'),
  makeInstitution('inst-citadel', '0001423053', '城堡投资', 'Citadel Advisors', '肯·格里芬', 'Ken Griffin', 'quant_other', '多策略量化、做市与基本面股票平台。', 'Multi-strategy quantitative & equities.'),
  makeInstitution('inst-two-sigma', '0001179392', '双西格玛投资', 'Two Sigma Investments', 'Two Sigma 团队', 'Two Sigma Team', 'quant_other', '数据科学与机器学习驱动量化投资。', 'Data-science driven systematic investing.'),
  makeInstitution('inst-deshaw', '0001009207', '德劭基金', 'D. E. Shaw & Co', 'D. E. Shaw 团队', 'D. E. Shaw Team', 'quant_other', '全球多资产量化与计算金融先驱。', 'Computational finance & multi-strategy.')
] as const

export function addCustomInstitutionCik(
  directory: readonly Flagship13fInstitutionEntry[],
  custom: {
    cik: string
    displayNameZh: string
    displayNameEn: string
    managerZh?: string
    managerEn?: string
    style?: InstitutionStyleGroup
  }
): Flagship13fInstitutionEntry[] {
  const padded = padCik10(custom.cik)
  const existing = directory.find((item) => item.cik === padded)
  if (existing) return [...directory]
  const entry = makeInstitution(
    `inst-custom-${padded}`,
    padded,
    custom.displayNameZh.trim() || `SEC 机构 CIK ${padded}`,
    custom.displayNameEn.trim() || `SEC Filer CIK ${padded}`,
    custom.managerZh?.trim() || '自定义追踪',
    custom.managerEn?.trim() || 'Custom Tracked Filer',
    custom.style ?? 'quant_other',
    undefined,
    undefined,
    true
  )
  return [...directory, entry]
}

// ---------------------------------------------------------------------------
// 13F InfoTable Extended Parser (Share Count + Value + Weight Bps) & 4-KPI Diff
// ---------------------------------------------------------------------------

export interface Sec13fDetailedHolding {
  symbol: string
  cusip: string
  issuerName: string
  shares: number
  valueThousandsUsd: number
  weightBps: number
  hasOption: boolean
}

export type Sec13fHoldingChangeKind =
  | 'new'
  | 'increased'
  | 'decreased'
  | 'exited'
  | 'unchanged'
  | 'no_prior_quarter'

export interface Sec13fHoldingDiffRow {
  symbol: string
  cusip: string
  issuerName: string
  changeKind: Sec13fHoldingChangeKind
  currentShares: number
  priorShares: number | null
  shareDelta: number | null
  /** Explicit share-count percentage change (e.g. +25.0 means +25.0% shares); null when new/uncomparable. */
  shareChangePct: number | null
  currentWeightBps: number
  priorWeightBps: number | null
  /** Separate portfolio weight change in bps (and ppt = bps / 100), distinct from share count change! */
  weightChangeBps: number | null
  weightChangePpt: number | null
  currentValueThousandsUsd: number
  priorValueThousandsUsd: number | null
  valueDeltaThousandsUsd: number | null
}

export interface Sec13fQuarterlyDiffSnapshot {
  cik: string
  filerName: string
  reportPeriod: string
  priorReportPeriod: string | null
  disclosedAt: string
  accessionNo: string
  secFilingUrl: string
  hasPriorQuarter: boolean
  /** Explicit quarterly diff state (R6-12/R6-13): 'prior_unavailable' NEVER marks all holdings NEW; 'unavailable' NEVER marks all EXITED! */
  comparisonStatus: 'comparable' | 'prior_unavailable' | 'unavailable'
  newCount: number
  increasedCount: number
  decreasedCount: number
  exitedCount: number
  unchangedCount: number
  totalReportedValueThousandsUsd: number
  largestAdd: Sec13fHoldingDiffRow | null
  largestCut: Sec13fHoldingDiffRow | null
  holdings: Sec13fHoldingDiffRow[]
  credibility: DataCredibilityMetadata
}

function extractTagText(block: string, tagNames: readonly string[]): string {
  for (const tag of tagNames) {
    const re = new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`, 'i')
    const m = block.match(re)
    if (m && m[1] != null) return stripHtmlToPlainText(m[1], 160)
  }
  return ''
}

/**
 * Extracts per-CUSIP share counts (`<sshPrnamt>`) & reported value alongside `parseSec13fInfoTableXml`
 * canonical ticker mapping and normalized 10,000 bps weights.
 */
export function parseSec13fDetailedHoldingsXml(
  xmlText: string,
  meta: {
    cik: string
    filerName: string
    reportPeriod: string
    accessionNo: string
    amendmentType?: string | null
    disclosedAt: string
    sourceUrl?: string | null
  }
): {
  isNoticeOnly: boolean
  totalValueThousandsUsd: number
  holdings: Sec13fDetailedHolding[]
} {
  assertSafeXmlNoDtd(xmlText)
  const baseParsed = parseSec13fInfoTableXml(xmlText, meta, 'en')
  if (baseParsed.isNoticeOnly) {
    return { isNoticeOnly: true, totalValueThousandsUsd: 0, holdings: [] }
  }

  const rowBlocks =
    xmlText.match(/<(?:[\w-]+:)?infoTable\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?infoTable>/gi) ?? []

  const sharesByKey = new Map<string, { shares: number; valueThousands: number; hasOption: boolean }>()
  for (const block of rowBlocks) {
    const rawIssuer = extractTagText(block, ['nameOfIssuer'])
    const rawCusip = extractTagText(block, ['cusip']).toUpperCase().replace(/[^A-Z0-9]/g, '')
    const rawValue = Number.parseFloat(extractTagText(block, ['value']).replace(/,/g, ''))
    const rawShares = Number.parseFloat(extractTagText(block, ['sshPrnamt']).replace(/,/g, ''))
    const putCall = extractTagText(block, ['putCall']).toUpperCase()
    if (!rawIssuer || !Number.isFinite(rawValue) || rawValue <= 0) continue

    const key = rawCusip || rawIssuer.toUpperCase()
    const prev = sharesByKey.get(key) ?? { shares: 0, valueThousands: 0, hasOption: false }
    prev.shares += Number.isFinite(rawShares) && rawShares > 0 ? Math.round(rawShares) : 0
    prev.valueThousands += rawValue
    if (putCall === 'PUT' || putCall === 'CALL') prev.hasOption = true
    sharesByKey.set(key, prev)
  }

  const holdings: Sec13fDetailedHolding[] = baseParsed.holdings.map((h) => {
    const key = (h.cusip || h.name).toUpperCase()
    const extra = sharesByKey.get(key)
    return {
      symbol: h.symbol,
      cusip: h.cusip ?? '',
      issuerName: h.name,
      shares: extra?.shares ?? 0,
      valueThousandsUsd: extra?.valueThousands ?? 0,
      weightBps: h.weightBps,
      hasOption: extra?.hasOption ?? Boolean(h.weightNote)
    }
  })

  return {
    isNoticeOnly: false,
    totalValueThousandsUsd: baseParsed.totalReportedValueThousands,
    holdings
  }
}

/**
 * Computes the 4-KPI 13F quarterly diff with SEPARATE share-count change vs portfolio weight ppt change.
 */
export function computeSec13fQuarterlyDiff(input: {
  cik: string
  filerName: string
  currentPeriod: string
  priorPeriod: string | null
  disclosedAt: string
  accessionNo: string
  secFilingUrl: string
  currentHoldings: readonly Sec13fDetailedHolding[]
  priorHoldings: readonly Sec13fDetailedHolding[] | null
  priorFetchError?: string | null
  fetchedAt: string
}): Sec13fQuarterlyDiffSnapshot {
  // Round 6 R6-13: If current quarter failed or yielded empty holdings while prior exists,
  // NEVER emit fake mass EXITED rows — return explicit unavailable snapshot!
  if (input.currentHoldings.length === 0) {
    return {
      cik: input.cik,
      filerName: input.filerName,
      reportPeriod: input.currentPeriod,
      priorReportPeriod: input.priorPeriod,
      disclosedAt: input.disclosedAt,
      accessionNo: input.accessionNo,
      secFilingUrl: input.secFilingUrl,
      hasPriorQuarter: false,
      comparisonStatus: 'unavailable',
      newCount: 0,
      increasedCount: 0,
      decreasedCount: 0,
      exitedCount: 0,
      unchangedCount: 0,
      totalReportedValueThousandsUsd: 0,
      largestAdd: null,
      largestCut: null,
      holdings: [],
      credibility: createUnavailableCredibility({
        source: 'sec_edgar_13f',
        sourceUrl: input.secFilingUrl,
        fetchedAt: input.fetchedAt,
        reasonCode: 'CURRENT_QUARTER_PARSE_EMPTY',
        reasonZh: '本季 13F-HR 持仓表解析失败或为空，已拒绝按全仓清仓处理',
        reasonEn: 'Current quarter 13F-HR holdings failed to parse or were empty; refusing to fabricate EXITED positions'
      })
    }
  }

  const hasPrior = input.priorHoldings !== null && input.priorHoldings.length > 0
  const totalValue = input.currentHoldings.reduce((acc, h) => acc + h.valueThousandsUsd, 0)

  if (!hasPrior) {
    const rows: Sec13fHoldingDiffRow[] = input.currentHoldings.map((h) => ({
      symbol: h.symbol,
      cusip: h.cusip,
      issuerName: h.issuerName,
      changeKind: 'no_prior_quarter',
      currentShares: h.shares,
      priorShares: null,
      shareDelta: null,
      shareChangePct: null,
      currentWeightBps: h.weightBps,
      priorWeightBps: null,
      weightChangeBps: null,
      weightChangePpt: null,
      currentValueThousandsUsd: h.valueThousandsUsd,
      priorValueThousandsUsd: null,
      valueDeltaThousandsUsd: null
    }))
    return {
      cik: input.cik,
      filerName: input.filerName,
      reportPeriod: input.currentPeriod,
      priorReportPeriod: null,
      disclosedAt: input.disclosedAt,
      accessionNo: input.accessionNo,
      secFilingUrl: input.secFilingUrl,
      hasPriorQuarter: false,
      comparisonStatus: 'prior_unavailable',
      newCount: 0,
      increasedCount: 0,
      decreasedCount: 0,
      exitedCount: 0,
      unchangedCount: 0,
      totalReportedValueThousandsUsd: totalValue,
      largestAdd: null,
      largestCut: null,
      holdings: rows,
      credibility: createCredibilityMetadata({
        source: 'sec_edgar_13f',
        sourceUrl: input.secFilingUrl,
        fetchedAt: input.fetchedAt,
        publishedAt: `${input.disclosedAt}T00:00:00Z`,
        effectiveDate: input.currentPeriod,
        dataQuality: input.priorFetchError ? 'PARTIAL' : 'CONFIRMED',
        currency: 'USD',
        methodology: 'sec-13f-hr-single-quarter',
        ...(input.priorFetchError
          ? {
              unavailableReasonCode: 'PRIOR_QUARTER_UNAVAILABLE',
              unavailableReasonZh: `上一季度 13F-HR 拉取失败（${input.priorFetchError}），仅展示本季持仓，不标记全仓新建`,
              unavailableReasonEn: `Prior quarter 13F-HR fetch failed (${input.priorFetchError}); showing current holdings without fabricating NEW tags`
            }
          : {})
      })
    }
  }

  const currByKey = new Map<string, Sec13fDetailedHolding>()
  for (const h of input.currentHoldings) {
    currByKey.set((h.cusip || h.symbol).toUpperCase(), h)
  }
  const prevByKey = new Map<string, Sec13fDetailedHolding>()
  for (const h of input.priorHoldings!) {
    prevByKey.set((h.cusip || h.symbol).toUpperCase(), h)
  }

  const allKeys = new Set<string>([...currByKey.keys(), ...prevByKey.keys()])
  const rows: Sec13fHoldingDiffRow[] = []

  let newCount = 0
  let increasedCount = 0
  let decreasedCount = 0
  let exitedCount = 0
  let unchangedCount = 0

  for (const key of allKeys) {
    const c = currByKey.get(key)
    const p = prevByKey.get(key)

    let changeKind: Sec13fHoldingChangeKind
    if (c && !p) {
      changeKind = 'new'
      newCount += 1
    } else if (!c && p) {
      changeKind = 'exited'
      exitedCount += 1
    } else if (c && p) {
      // Strictly judge share-count action by actual shares (NOT price-driven weight drift!)
      if (c.shares > p.shares) {
        changeKind = 'increased'
        increasedCount += 1
      } else if (c.shares < p.shares) {
        changeKind = 'decreased'
        decreasedCount += 1
      } else {
        changeKind = 'unchanged'
        unchangedCount += 1
      }
    } else {
      continue
    }

    const currShares = c?.shares ?? 0
    const priorShares = p?.shares ?? 0
    const shareDelta = currShares - priorShares
    const shareChangePct =
      priorShares > 0 ? Math.round(((currShares - priorShares) / priorShares) * 10_000) / 100 : null

    const currWeightBps = c?.weightBps ?? 0
    const priorWeightBps = p?.weightBps ?? 0
    const weightChangeBps = currWeightBps - priorWeightBps
    const weightChangePpt = Math.round(weightChangeBps) / 100

    const currVal = c?.valueThousandsUsd ?? 0
    const priorVal = p?.valueThousandsUsd ?? 0

    rows.push({
      symbol: (c ?? p)!.symbol,
      cusip: (c ?? p)!.cusip,
      issuerName: (c ?? p)!.issuerName,
      changeKind,
      currentShares: currShares,
      priorShares: p ? priorShares : 0,
      shareDelta,
      shareChangePct,
      currentWeightBps: currWeightBps,
      priorWeightBps: p ? priorWeightBps : 0,
      weightChangeBps,
      weightChangePpt,
      currentValueThousandsUsd: currVal,
      priorValueThousandsUsd: p ? priorVal : 0,
      valueDeltaThousandsUsd: currVal - priorVal
    })
  }

  rows.sort((a, b) => {
    if (b.currentWeightBps !== a.currentWeightBps) return b.currentWeightBps - a.currentWeightBps
    return (b.priorWeightBps ?? 0) - (a.priorWeightBps ?? 0)
  })

  const adds = rows
    .filter((r) => r.changeKind === 'new' || r.changeKind === 'increased')
    .sort((a, b) => (b.valueDeltaThousandsUsd ?? 0) - (a.valueDeltaThousandsUsd ?? 0))
  const cuts = rows
    .filter((r) => r.changeKind === 'exited' || r.changeKind === 'decreased')
    .sort((a, b) => (a.valueDeltaThousandsUsd ?? 0) - (b.valueDeltaThousandsUsd ?? 0))

  return {
    cik: input.cik,
    filerName: input.filerName,
    reportPeriod: input.currentPeriod,
    priorReportPeriod: input.priorPeriod,
    disclosedAt: input.disclosedAt,
    accessionNo: input.accessionNo,
    secFilingUrl: input.secFilingUrl,
    hasPriorQuarter: true,
    comparisonStatus: 'comparable',
    newCount,
    increasedCount,
    decreasedCount,
    exitedCount,
    unchangedCount,
    totalReportedValueThousandsUsd: totalValue,
    largestAdd: adds[0] ?? null,
    largestCut: cuts[0] ?? null,
    holdings: rows,
    credibility: createCredibilityMetadata({
      source: 'sec_edgar_13f',
      sourceUrl: input.secFilingUrl,
      fetchedAt: input.fetchedAt,
      publishedAt: `${input.disclosedAt}T00:00:00Z`,
      effectiveDate: input.currentPeriod,
      dataQuality: 'CONFIRMED',
      currency: 'USD',
      methodology: 'sec-13f-hr-2q-share-and-weight-diff'
    })
  }
}

// ---------------------------------------------------------------------------
// Form 4 Executive Directory & XXE-Safe Form 4 XML Parser
// ---------------------------------------------------------------------------

export interface CuratedForm4ExecutiveEntry {
  id: string
  personName: string
  companyName: string
  symbol: string
  companyCik: string
  roleZh: string
  roleEn: string
  secCompanyUrl: string
}

export const CURATED_FORM4_EXECUTIVES: readonly CuratedForm4ExecutiveEntry[] = [
  { id: 'exec-jensen-huang', personName: 'Jensen Huang', companyName: 'NVIDIA Corp.', symbol: 'NVDA', companyCik: '0001045810', roleZh: '总裁兼首席执行官', roleEn: 'President & CEO', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0001045810' },
  { id: 'exec-tim-cook', personName: 'Timothy D. Cook', companyName: 'Apple Inc.', symbol: 'AAPL', companyCik: '0000320193', roleZh: '首席执行官', roleEn: 'Chief Executive Officer', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0000320193' },
  { id: 'exec-satya-nadella', personName: 'Satya Nadella', companyName: 'Microsoft Corp.', symbol: 'MSFT', companyCik: '0000789019', roleZh: '董事长兼首席执行官', roleEn: 'Chair & CEO', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0000789019' },
  { id: 'exec-jeff-bezos', personName: 'Jeffrey P. Bezos', companyName: 'Amazon.com Inc.', symbol: 'AMZN', companyCik: '0001018724', roleZh: '执行董事长', roleEn: 'Executive Chair', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0001018724' },
  { id: 'exec-mark-zuckerberg', personName: 'Mark Zuckerberg', companyName: 'Meta Platforms Inc.', symbol: 'META', companyCik: '0001326801', roleZh: '董事长兼首席执行官', roleEn: 'Chair & CEO', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0001326801' },
  { id: 'exec-sundar-pichai', personName: 'Sundar Pichai', companyName: 'Alphabet Inc.', symbol: 'GOOGL', companyCik: '0001652044', roleZh: '首席执行官', roleEn: 'Chief Executive Officer', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0001652044' },
  { id: 'exec-lisa-su', personName: 'Lisa T. Su', companyName: 'Advanced Micro Devices', symbol: 'AMD', companyCik: '0000002488', roleZh: '董事长兼首席执行官', roleEn: 'Chair & CEO', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0000002488' },
  { id: 'exec-hock-tan', personName: 'Hock E. Tan', companyName: 'Broadcom Inc.', symbol: 'AVGO', companyCik: '0001730168', roleZh: '总裁兼首席执行官', roleEn: 'President & CEO', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0001730168' },
  { id: 'exec-jamie-dimon', personName: 'James Dimon', companyName: 'JPMorgan Chase & Co.', symbol: 'JPM', companyCik: '0000019617', roleZh: '董事长兼首席执行官', roleEn: 'Chair & CEO', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0000019617' },
  { id: 'exec-david-ricks', personName: 'David A. Ricks', companyName: 'Eli Lilly and Co.', symbol: 'LLY', companyCik: '0000059478', roleZh: '董事长兼首席执行官', roleEn: 'Chair & CEO', secCompanyUrl: 'https://www.sec.gov/edgar/browse/?CIK=0000059478' }
] as const

export type Form4ActionKind = 'buy' | 'sell' | 'grant' | 'exercise' | 'tax_withhold' | 'gift' | 'other'

export interface ParsedForm4Trade {
  personName: string
  role: string
  companyName: string
  symbol: string
  tradeDate: string
  filingDate: string | null
  transactionCode: string // SEC Form 4 code: P, S, A, M, F, G, etc.
  actionKind: Form4ActionKind
  shares: number
  pricePerShareUsd: number | null
  sharesOwnedFollowing: number | null
  estimatedValueUsd: number | null
  secFilingUrl: string
  accessionNo: string
}

export interface Form4ExecutiveActivityGroup {
  personKey: string
  personName: string
  companyName: string
  symbol: string
  role: string
  latestTradeDate: string
  tradeCount: number
  trades: ParsedForm4Trade[]
}

function mapForm4CodeToAction(code: string): Form4ActionKind {
  switch (code.trim().toUpperCase()) {
    case 'P':
      return 'buy'
    case 'S':
      return 'sell'
    case 'A':
      return 'grant'
    case 'M':
    case 'C':
    case 'X':
      return 'exercise'
    case 'F':
      return 'tax_withhold'
    case 'G':
      return 'gift'
    default:
      return 'other'
  }
}

export function parseSecForm4Xml(
  xmlText: string,
  meta: { secFilingUrl: string; accessionNo: string; filingDate?: string | null }
): ParsedForm4Trade[] {
  assertSafeXmlNoDtd(xmlText)

  const symbol = extractTagText(xmlText, ['issuerTradingSymbol']).toUpperCase()
  const companyName = extractTagText(xmlText, ['issuerName'])
  const personName = extractTagText(xmlText, ['rptOwnerName'])
  const officerTitle = extractTagText(xmlText, ['officerTitle'])
  const isDirector = extractTagText(xmlText, ['isDirector']).toLowerCase()
  const role = officerTitle || (isDirector === '1' || isDirector === 'true' ? 'Director' : 'Insider')
  const periodOfReport = extractTagText(xmlText, ['periodOfReport']).slice(0, 10)
  const resolvedFilingDate =
    meta.filingDate && /^\d{4}-\d{2}-\d{2}$/.test(meta.filingDate.slice(0, 10))
      ? meta.filingDate.slice(0, 10)
      : /^\d{4}-\d{2}-\d{2}$/.test(periodOfReport)
        ? periodOfReport
        : null

  if (!symbol || !personName) return []

  const txBlocks = [
    ...(xmlText.match(/<(?:[\w-]+:)?nonDerivativeTransaction\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?nonDerivativeTransaction>/gi) ?? []),
    ...(xmlText.match(/<(?:[\w-]+:)?derivativeTransaction\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?derivativeTransaction>/gi) ?? [])
  ]

  const trades: ParsedForm4Trade[] = []
  for (const block of txBlocks) {
    const tradeDate = extractTagText(block, ['transactionDate']).slice(0, 10)
    const txCode = extractTagText(block, ['transactionCode']).toUpperCase()
    const sharesBlock = block.match(/<(?:[\w-]+:)?transactionShares\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?transactionShares>/i)?.[0] ?? ''
    const priceBlock = block.match(/<(?:[\w-]+:)?transactionPricePerShare\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?transactionPricePerShare>/i)?.[0] ?? ''
    const postBlock = block.match(/<(?:[\w-]+:)?sharesOwnedFollowingTransaction\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?sharesOwnedFollowingTransaction>/i)?.[0] ?? ''
    const shares = Number.parseFloat(extractTagText(sharesBlock, ['value']).replace(/,/g, ''))
    const price = Number.parseFloat(extractTagText(priceBlock, ['value']).replace(/,/g, ''))
    const postSharesRaw = Number.parseFloat(extractTagText(postBlock, ['value']).replace(/,/g, ''))

    if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate) || !txCode || !Number.isFinite(shares) || shares <= 0) {
      continue
    }

    const validPrice = Number.isFinite(price) && price >= 0 ? price : null
    const sharesOwnedFollowing = Number.isFinite(postSharesRaw) && postSharesRaw >= 0 ? Math.round(postSharesRaw) : null
    trades.push({
      personName,
      role,
      companyName: companyName || symbol,
      symbol,
      tradeDate,
      filingDate: resolvedFilingDate,
      transactionCode: txCode,
      actionKind: mapForm4CodeToAction(txCode),
      shares: Math.round(shares),
      pricePerShareUsd: validPrice,
      sharesOwnedFollowing,
      estimatedValueUsd: validPrice !== null ? Math.round(shares * validPrice * 100) / 100 : null,
      secFilingUrl: meta.secFilingUrl,
      accessionNo: meta.accessionNo
    })
  }

  return trades
}

export function groupForm4TradesByPerson(
  trades: readonly ParsedForm4Trade[]
): Form4ExecutiveActivityGroup[] {
  const byPerson = new Map<string, Form4ExecutiveActivityGroup>()
  for (const t of trades) {
    const personKey = `${t.symbol}::${t.personName.trim().toLowerCase()}`
    let grp = byPerson.get(personKey)
    if (!grp) {
      grp = {
        personKey,
        personName: t.personName,
        companyName: t.companyName,
        symbol: t.symbol,
        role: t.role,
        latestTradeDate: t.tradeDate,
        tradeCount: 0,
        trades: []
      }
      byPerson.set(personKey, grp)
    }
    grp.trades.push(t)
    grp.tradeCount += 1
    if (t.tradeDate > grp.latestTradeDate) grp.latestTradeDate = t.tradeDate
  }

  return Array.from(byPerson.values())
    .map((g) => ({
      ...g,
      trades: g.trades.sort((a, b) => b.tradeDate.localeCompare(a.tradeDate))
    }))
    .sort((a, b) => b.latestTradeDate.localeCompare(a.latestTradeDate) || b.tradeCount - a.tradeCount)
}

// ---------------------------------------------------------------------------
// Congress PTR Politician Directory & Compliant Official Import Adapter
// ---------------------------------------------------------------------------

export interface CuratedPtrPoliticianEntry {
  id: string
  bioguideId: string
  personName: string
  chamber: 'House' | 'Senate'
  party: 'D' | 'R' | 'I'
  stateDistrict: string
  officialDisclosureUrl: string
  complianceNoteZh: string
  complianceNoteEn: string
}

export const CURATED_PTR_POLITICIANS: readonly CuratedPtrPoliticianEntry[] = [
  {
    id: 'ptr-pelosi',
    bioguideId: 'P000197',
    personName: 'Nancy Pelosi',
    chamber: 'House',
    party: 'D',
    stateDistrict: 'CA-11',
    officialDisclosureUrl: 'https://disclosures-clerk.house.gov/FinancialDisclosure',
    complianceNoteZh: '来源于美国众议院公开财务披露检索门户（PTR），支持导入官方披露元数据',
    complianceNoteEn: 'Sourced from the official U.S. House Clerk Financial Disclosure PTR portal; supports user-imported filing records'
  },
  {
    id: 'ptr-mccaul',
    bioguideId: 'M001157',
    personName: 'Michael McCaul',
    chamber: 'House',
    party: 'R',
    stateDistrict: 'TX-10',
    officialDisclosureUrl: 'https://disclosures-clerk.house.gov/FinancialDisclosure',
    complianceNoteZh: '来源于美国众议院公开财务披露检索门户（PTR）',
    complianceNoteEn: 'Sourced from the official U.S. House Clerk Financial Disclosure PTR portal'
  },
  {
    id: 'ptr-khanna',
    bioguideId: 'K000389',
    personName: 'Ro Khanna',
    chamber: 'House',
    party: 'D',
    stateDistrict: 'CA-17',
    officialDisclosureUrl: 'https://disclosures-clerk.house.gov/FinancialDisclosure',
    complianceNoteZh: '来源于美国众议院公开财务披露检索门户（PTR）',
    complianceNoteEn: 'Sourced from the official U.S. House Clerk Financial Disclosure PTR portal'
  },
  {
    id: 'ptr-gottheimer',
    bioguideId: 'G000583',
    personName: 'Josh Gottheimer',
    chamber: 'House',
    party: 'D',
    stateDistrict: 'NJ-05',
    officialDisclosureUrl: 'https://disclosures-clerk.house.gov/FinancialDisclosure',
    complianceNoteZh: '来源于美国众议院公开财务披露检索门户（PTR）',
    complianceNoteEn: 'Sourced from the official U.S. House Clerk Financial Disclosure PTR portal'
  },
  {
    id: 'ptr-tuberville',
    bioguideId: 'T000278',
    personName: 'Tommy Tuberville',
    chamber: 'Senate',
    party: 'R',
    stateDistrict: 'AL',
    officialDisclosureUrl: 'https://efdsearch.senate.gov/search/',
    complianceNoteZh: '来源于美国参议院公开电子财务披露门户（eFD PTR），遵循官网条款不绕过访问验证',
    complianceNoteEn: 'Sourced from the official U.S. Senate eFD PTR portal; strictly complies with portal access terms without scraping'
  },
  {
    id: 'ptr-mullin',
    bioguideId: 'M001190',
    personName: 'Markwayne Mullin',
    chamber: 'Senate',
    party: 'R',
    stateDistrict: 'OK',
    officialDisclosureUrl: 'https://efdsearch.senate.gov/search/',
    complianceNoteZh: '来源于美国参议院公开电子财务披露门户（eFD PTR）',
    complianceNoteEn: 'Sourced from the official U.S. Senate eFD PTR portal'
  }
] as const

export interface PtrImportedFilingRecord {
  id: string
  politicianId: string
  personName: string
  chamber: 'House' | 'Senate'
  party: 'D' | 'R' | 'I'
  stateDistrict: string
  symbol: string
  assetDescription: string
  tradeType: 'purchase' | 'sale' | 'exchange'
  transactionDate: string
  disclosureDate: string
  amountRangeUsd: string
  officialFilingUrl: string
}

/**
 * Compliant user-import adapter for official House/Senate PTR JSON payloads.
 * Never scrapes restricted pages or bypasses anti-bot gates.
 */
export function importOfficialPtrDisclosures(
  rawJsonText: string
): { records: PtrImportedFilingRecord[]; errors: string[] } {
  const errors: string[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJsonText)
  } catch (err) {
    return {
      records: [],
      errors: [`Invalid JSON payload: ${err instanceof Error ? err.message : String(err)}`]
    }
  }

  const rows = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { records?: unknown }).records)
      ? ((parsed as { records: unknown[] }).records)
      : null

  if (!rows) {
    return { records: [], errors: ['Expected a JSON array or { records: [...] } payload'] }
  }

  const records: PtrImportedFilingRecord[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const rawRow = rows[i]
    if (!rawRow || typeof rawRow !== 'object') {
      errors.push(`Row ${i + 1}: expected JSON object`)
      continue
    }
    const r = rawRow as Record<string, unknown>
    const personName = String(r.personName ?? r.representative ?? r.senator ?? '').trim()
    const symbol = String(r.symbol ?? r.ticker ?? '').trim().toUpperCase()
    const txDate = String(r.transactionDate ?? r.transaction_date ?? '').trim().slice(0, 10)
    const rawDiscDate = String(r.disclosureDate ?? r.disclosure_date ?? '').trim().slice(0, 10)
    const rawType = String(r.tradeType ?? r.type ?? '').trim().toLowerCase()
    const rawAmount = String(r.amountRangeUsd ?? r.amount ?? '').trim()
    const officialUrl = String(r.officialFilingUrl ?? r.ptr_link ?? '').trim()

    // Round 6 Strict Validation: REJECT incomplete PTR rows (missing personName, ticker, date, or dollar range!)
    // NEVER fabricate 'Undisclosed' or silent fallback dates!
    if (!personName || !symbol || !/^[A-Z0-9.-]{1,12}$/.test(symbol) || !/^\d{4}-\d{2}-\d{2}$/.test(txDate) || !rawAmount) {
      errors.push(
        `Row ${i + 1}: rejected incomplete PTR record (requires personName, valid ticker symbol, YYYY-MM-DD transactionDate, and amountRangeUsd)`
      )
      continue
    }

    if (rawDiscDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawDiscDate)) {
      errors.push(`Row ${i + 1}: invalid disclosureDate "${rawDiscDate}" (expected YYYY-MM-DD)`)
      continue
    }

    const matchedDir = CURATED_PTR_POLITICIANS.find(
      (p) => p.personName.toLowerCase() === personName.toLowerCase()
    )
    const tradeType: 'purchase' | 'sale' | 'exchange' = rawType.includes('sale')
      ? 'sale'
      : rawType.includes('exchange')
        ? 'exchange'
        : 'purchase'

    const safeUrl =
      officialUrl.startsWith('https://')
        ? officialUrl
        : matchedDir?.officialDisclosureUrl ?? 'https://disclosures-clerk.house.gov/FinancialDisclosure'

    records.push({
      id: `ptr-rec-${personName.toLowerCase().replace(/[^a-z0-9]/g, '')}-${symbol}-${txDate}-${i}`,
      politicianId: matchedDir?.id ?? `ptr-custom-${personName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      personName,
      chamber: matchedDir?.chamber ?? (String(r.chamber ?? 'House') === 'Senate' ? 'Senate' : 'House'),
      party: (matchedDir?.party ?? (String(r.party ?? 'I').slice(0, 1).toUpperCase() as 'D' | 'R' | 'I')),
      stateDistrict: matchedDir?.stateDistrict ?? String(r.stateDistrict ?? r.district ?? 'US'),
      symbol,
      assetDescription: String(r.assetDescription ?? r.asset_description ?? symbol).trim(),
      tradeType,
      transactionDate: txDate,
      disclosureDate: rawDiscDate || txDate,
      amountRangeUsd: rawAmount,
      officialFilingUrl: safeUrl
    })
  }

  return { records, errors }
}

// ---------------------------------------------------------------------------
// Live SEC EDGAR Service + Disclosure Subscription Watcher
// ---------------------------------------------------------------------------

export interface ObservedFilingNotice {
  entityKind: 'institution_13f' | 'congress_ptr' | 'insider_form4'
  entityId: string
  filingKey: string // accessionNo or deterministic official filing key
  symbol?: string | null
  referencedSymbols?: readonly string[]
  titleZh: string
  titleEn: string
  summaryZh?: string | null
  summaryEn?: string | null
  filingDate: string
  disclosedAt: string
  sourceUrl?: string | null
  payloadJson?: string
}

export interface DisclosureWatchOutcome {
  checkedSubscriptions: number
  newInboxItemsWritten: number
  portfolioRelatedCount: number
  writtenIds: string[]
}

export interface DisclosureDirectoryServiceOptions {
  fetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  timeoutMs?: number
}

export class DisclosureDirectoryService {
  private readonly scopedFetch: PolicyFetchFn
  private readonly nowProvider: () => Date
  private readonly timeoutMs: number

  constructor(options: DisclosureDirectoryServiceOptions = {}) {
    this.scopedFetch = createPolicyScopedFetch('MarketIntelPolicy', options.fetchFn)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.timeoutMs = Math.max(1_000, Math.min(30_000, options.timeoutMs ?? 12_000))
  }

  private async fetchSecText(url: string, accept: string, signal?: AbortSignal): Promise<string> {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await this.scopedFetch(url, {
        method: 'GET',
        headers: {
          Accept: accept,
          'User-Agent': SEC_EDGAR_USER_AGENT
        },
        signal: controller.signal
      })
      if (!res.ok) {
        throw new Error(`SEC EDGAR HTTP ${res.status} for ${url}`)
      }
      return await res.text()
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Fetches the latest two 13F-HR / 13F-HR/A filings for an institution from SEC EDGAR
   * (strictly skipping 13F-NT notice-only filings) and computes the 4-KPI quarterly diff.
   */
  public async fetch13fInstitutionQuarterlyDiff(
    cikInput: string,
    options?: { filerNameOverride?: string; signal?: AbortSignal }
  ): Promise<Sec13fQuarterlyDiffSnapshot> {
    const cik = padCik10(cikInput)
    const cikNumeric = String(Number.parseInt(cik, 10))
    const fetchedAt = this.nowProvider().toISOString()
    const builtin = FLAGSHIP_13F_INSTITUTIONS.find((f) => f.cik === cik)
    const fallbackName = options?.filerNameOverride || builtin?.displayNameEn || `SEC Filer CIK ${cik}`
    const submissionsUrl = `https://data.sec.gov/submissions/CIK${cik}.json`

    try {
      const subText = await this.fetchSecText(submissionsUrl, 'application/json', options?.signal)
      const subJson = JSON.parse(subText) as {
        name?: string
        filings?: {
          recent?: {
            form?: string[]
            accessionNumber?: string[]
            filingDate?: string[]
            reportDate?: string[]
          }
        }
      }

      const filerName = options?.filerNameOverride || builtin?.displayNameEn || subJson.name || fallbackName
      const recent = subJson.filings?.recent
      const forms = recent?.form ?? []
      const accessions = recent?.accessionNumber ?? []
      const filingDates = recent?.filingDate ?? []
      const reportDates = recent?.reportDate ?? []

      const hrIndices: number[] = []
      const seenReportPeriods = new Set<string>()
      for (let i = 0; i < forms.length; i += 1) {
        const f = (forms[i] ?? '').trim().toUpperCase()
        if (f !== '13F-HR' && f !== '13F-HR/A') continue // strictly skip 13F-NT
        if (!accessions[i]) continue
        const rp = (reportDates[i] || filingDates[i] || '').slice(0, 10)
        if (seenReportPeriods.has(rp)) continue // prefer latest amendment per report period
        seenReportPeriods.add(rp)
        hrIndices.push(i)
        if (hrIndices.length >= 2) break
      }

      if (hrIndices.length === 0) {
        return {
          cik,
          filerName,
          reportPeriod: '',
          priorReportPeriod: null,
          disclosedAt: '',
          accessionNo: '',
          secFilingUrl: submissionsUrl,
          hasPriorQuarter: false,
          comparisonStatus: 'unavailable',
          newCount: 0,
          increasedCount: 0,
          decreasedCount: 0,
          exitedCount: 0,
          unchangedCount: 0,
          totalReportedValueThousandsUsd: 0,
          largestAdd: null,
          largestCut: null,
          holdings: [],
          credibility: createUnavailableCredibility({
            source: 'sec_edgar_13f',
            sourceUrl: submissionsUrl,
            fetchedAt,
            reasonCode: 'NO_13F_HR_FILINGS',
            reasonZh: '未在 SEC EDGAR 找到该机构的有效 13F-HR 持仓申报文件',
            reasonEn: 'No valid 13F-HR holdings filings found on SEC EDGAR for this CIK'
          })
        }
      }

      const fetchSingleFiling = async (idx: number) => {
        const accessionNo = accessions[idx]
        const accClean = accessionNo.replace(/-/g, '')
        const filingDate = filingDates[idx] || fetchedAt.slice(0, 10)
        const reportPeriod = reportDates[idx] || filingDate
        const formType = forms[idx]

        const indexUrl = `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accClean}/index.json`
        const idxJson = JSON.parse(
          await this.fetchSecText(indexUrl, 'application/json', options?.signal)
        ) as { directory?: { item?: Array<{ name?: string }> } }

        const items = idxJson.directory?.item ?? []
        const xmlItem =
          items.find((it) => {
            const n = (it.name ?? '').toLowerCase()
            return n.endsWith('.xml') && n.includes('infotable')
          }) ??
          items.find((it) => {
            const n = (it.name ?? '').toLowerCase()
            return n.endsWith('.xml') && !n.includes('primary_doc') && !n.includes('xsl')
          })

        if (!xmlItem?.name) {
          throw new Error(`Missing InfoTable XML for ${accessionNo}`)
        }

        const xmlUrl = `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accClean}/${xmlItem.name}`
        const xmlText = await this.fetchSecText(xmlUrl, 'application/xml, text/xml', options?.signal)
        const parsed = parseSec13fDetailedHoldingsXml(xmlText, {
          cik,
          filerName,
          reportPeriod,
          accessionNo,
          amendmentType: formType,
          disclosedAt: filingDate,
          sourceUrl: xmlUrl
        })

        return { accessionNo, filingDate, reportPeriod, xmlUrl, parsed }
      }

      const currentFiling = await fetchSingleFiling(hrIndices[0])
      // Round 6 R6-12: If prior quarter fails to fetch/parse, isolate the error and pass `priorHoldings: null`
      // so `computeSec13fQuarterlyDiff` returns `comparisonStatus: 'prior_unavailable'` instead of failing the
      // whole request OR falsely labeling every current holding as NEW!
      let priorFiling: Awaited<ReturnType<typeof fetchSingleFiling>> | null = null
      let priorFetchError: string | null = null
      if (hrIndices.length >= 2) {
        try {
          priorFiling = await fetchSingleFiling(hrIndices[1])
          if (priorFiling.parsed.isNoticeOnly || priorFiling.parsed.holdings.length === 0) {
            priorFiling = null
            priorFetchError = 'Prior quarter 13F was notice-only or contained 0 holdings'
          }
        } catch (priorErr) {
          priorFiling = null
          priorFetchError = priorErr instanceof Error ? priorErr.message : String(priorErr)
        }
      }

      return computeSec13fQuarterlyDiff({
        cik,
        filerName,
        currentPeriod: currentFiling.reportPeriod,
        priorPeriod: priorFiling?.reportPeriod ?? null,
        disclosedAt: currentFiling.filingDate,
        accessionNo: currentFiling.accessionNo,
        secFilingUrl: currentFiling.xmlUrl,
        currentHoldings: currentFiling.parsed.holdings,
        priorHoldings: priorFiling ? priorFiling.parsed.holdings : null,
        priorFetchError,
        fetchedAt
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        cik,
        filerName: fallbackName,
        reportPeriod: '',
        priorReportPeriod: null,
        disclosedAt: '',
        accessionNo: '',
        secFilingUrl: submissionsUrl,
        hasPriorQuarter: false,
        comparisonStatus: 'unavailable',
        newCount: 0,
        increasedCount: 0,
        decreasedCount: 0,
        exitedCount: 0,
        unchangedCount: 0,
        totalReportedValueThousandsUsd: 0,
        largestAdd: null,
        largestCut: null,
        holdings: [],
        credibility: createUnavailableCredibility({
          source: 'sec_edgar_13f',
          sourceUrl: submissionsUrl,
          fetchedAt,
          reasonCode: 'SEC_FETCH_FAILED',
          reasonZh: `SEC EDGAR 13F 拉取失败，请稍后重试（${msg}）`,
          reasonEn: `SEC EDGAR 13F fetch failed; please retry (${msg})`
        })
      }
    }
  }

  /**
   * Fetches recent live SEC EDGAR Form 4 XML filings for a company CIK and groups trades by executive.
   */
  public async fetchForm4ExecutiveActivity(
    companyCikInput: string,
    options?: { maxFilings?: number; signal?: AbortSignal }
  ): Promise<{
    companyCik: string
    groups: Form4ExecutiveActivityGroup[]
    credibility: DataCredibilityMetadata
  }> {
    const cik = padCik10(companyCikInput)
    const cikNumeric = String(Number.parseInt(cik, 10))
    const fetchedAt = this.nowProvider().toISOString()
    const maxFilings = Math.max(1, Math.min(15, Math.trunc(options?.maxFilings ?? 8)))
    const submissionsUrl = `https://data.sec.gov/submissions/CIK${cik}.json`

    try {
      const subJson = JSON.parse(
        await this.fetchSecText(submissionsUrl, 'application/json', options?.signal)
      ) as {
        filings?: {
          recent?: {
            form?: string[]
            accessionNumber?: string[]
            filingDate?: string[]
            primaryDocument?: string[]
          }
        }
      }

      const recent = subJson.filings?.recent
      const forms = recent?.form ?? []
      const accessions = recent?.accessionNumber ?? []
      const filingDates = recent?.filingDate ?? []
      const primaryDocs = recent?.primaryDocument ?? []

      const trades: ParsedForm4Trade[] = []
      let fetchedCount = 0

      for (let i = 0; i < forms.length && fetchedCount < maxFilings; i += 1) {
        const f = (forms[i] ?? '').trim().toUpperCase()
        if (f !== '4' && f !== '4/A') continue
        const acc = accessions[i]
        const rawDoc = primaryDocs[i]
        if (!acc || !rawDoc) continue

        // Strip XSLT prefix (e.g. `xslF345X05/form4.xml` -> `form4.xml`) to fetch raw XML
        const cleanDoc = rawDoc.includes('/') ? rawDoc.split('/').pop()! : rawDoc
        if (!cleanDoc.toLowerCase().endsWith('.xml')) continue

        const accClean = acc.replace(/-/g, '')
        const xmlUrl = `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accClean}/${cleanDoc}`
        const xmlText = await this.fetchSecText(xmlUrl, 'application/xml, text/xml', options?.signal)
        const parsed = parseSecForm4Xml(xmlText, {
          secFilingUrl: xmlUrl,
          accessionNo: acc,
          filingDate: filingDates[i] ?? null
        })
        trades.push(...parsed)
        fetchedCount += 1
      }

      const groups = groupForm4TradesByPerson(trades)
      return {
        companyCik: cik,
        groups,
        credibility:
          groups.length > 0
            ? createCredibilityMetadata({
                source: 'sec_edgar_form4',
                sourceUrl: submissionsUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'CONFIRMED',
                currency: 'USD',
                methodology: 'sec-form4-xml-person-grouped'
              })
            : createUnavailableCredibility({
                source: 'sec_edgar_form4',
                sourceUrl: submissionsUrl,
                fetchedAt,
                reasonCode: 'NO_FORM4_TRADES',
                reasonZh: '未解析到近期 SEC Form 4 高管交易记录',
                reasonEn: 'No recent SEC Form 4 executive trades parsed'
              })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        companyCik: cik,
        groups: [],
        credibility: createUnavailableCredibility({
          source: 'sec_edgar_form4',
          sourceUrl: submissionsUrl,
          fetchedAt,
          reasonCode: 'SEC_FORM4_FETCH_FAILED',
          reasonZh: `SEC Form 4 拉取失败（${msg}）`,
          reasonEn: `SEC Form 4 fetch failed (${msg})`
        })
      }
    }
  }

  /**
   * Disclosure Update Watcher: compares observed new filings against subscribed entities
   * in `FundDisclosureRepository` and idempotently writes unread rows into `disclosure_inbox_items`.
   */
  public checkDisclosureSubscriptionUpdates(
    repo: FundDisclosureRepository,
    observedFilings: readonly ObservedFilingNotice[],
    portfolioContext?: {
      heldDirectSymbols?: readonly string[]
      heldFundUnderlyingSymbols?: readonly string[]
    }
  ): DisclosureWatchOutcome {
    const subscriptions = repo.listSubscriptions()
    const subByKey = new Map<string, (typeof subscriptions)[number]>()
    for (const sub of subscriptions) {
      if (!sub.notifyOnNewFiling) continue
      subByKey.set(`${sub.entityKind}::${sub.entityId}`, sub)
    }

    const existingInboxIds = new Set(
      repo.listInboxItems({ limit: 500 }).map((item) => item.id)
    )

    const portfolioKeys = new Set<string>()
    for (const s of portfolioContext?.heldDirectSymbols ?? []) {
      const k = normalizeUnderlyingKey(s)
      if (k) portfolioKeys.add(k)
    }
    for (const s of portfolioContext?.heldFundUnderlyingSymbols ?? []) {
      const k = normalizeUnderlyingKey(s)
      if (k) portfolioKeys.add(k)
    }

    const writtenIds: string[] = []
    let portfolioRelatedCount = 0

    for (const filing of observedFilings) {
      const sub = subByKey.get(`${filing.entityKind}::${filing.entityId}`)
      if (!sub) continue

      const inboxId = `dinbox-${filing.entityKind}-${filing.entityId}-${filing.filingKey.replace(/[^a-zA-Z0-9_-]/g, '')}`
      if (existingInboxIds.has(inboxId)) continue

      const candidateSyms = [
        ...(filing.symbol ? [filing.symbol] : []),
        ...(filing.referencedSymbols ?? [])
      ]
      const isPortfolioRelated = candidateSyms.some((sym) => {
        const key = normalizeUnderlyingKey(sym)
        return Boolean(key && portfolioKeys.has(key))
      })

      repo.upsertInboxItem({
        id: inboxId,
        subscriptionId: sub.id,
        entityKind: filing.entityKind,
        entityId: filing.entityId,
        symbol: filing.symbol ?? null,
        titleZh: filing.titleZh,
        titleEn: filing.titleEn,
        summaryZh: filing.summaryZh ?? null,
        summaryEn: filing.summaryEn ?? null,
        filingDate: filing.filingDate,
        disclosedAt: filing.disclosedAt,
        sourceUrl: filing.sourceUrl ?? null,
        isRead: false,
        isPortfolioRelated,
        payloadJson: filing.payloadJson ?? '{}'
      })

      existingInboxIds.add(inboxId)
      writtenIds.push(inboxId)
      if (isPortfolioRelated) portfolioRelatedCount += 1
    }

    return {
      checkedSubscriptions: subByKey.size,
      newInboxItemsWritten: writtenIds.length,
      portfolioRelatedCount,
      writtenIds
    }
  }
}
