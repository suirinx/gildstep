// Main-process Market Breadth & Sector Board Rankings Service for Gildstep v1.3.0.
// Fetches EastMoney Industry & Concept boards strictly through proxy-isolated QuoteSessionClient
// with a 15-minute TTL cache and graceful offline fallback, computes CN_A & US structural breadth
// from confirmed cached OHLCV bars in MarketCacheDb, and overlays Gildstep personal direct &
// look-through sector exposure.

import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import { normalizeUnderlyingKey } from '../../../shared/engine/lookthrough'
import { PRICE_SCALE } from '../../../shared/engine/money'
import { findBuiltinL4SectorDefinition } from '../../../shared/engine/screeningFunnelUniverse'
import {
  isNonInvestmentAssetClass,
  type ComputedPosition,
  type LookthroughResult,
  type Market,
  type MarketBreadthAndSectorsSnapshot,
  type MarketDataQualitySummary,
  type MarketStructureBreadthStats,
  type OhlcvAdjustmentMode,
  type SectorBoardRankingItem,
  type TaxonomyOverviewResult
} from '../../../shared/types/domain'
import type { MarketCacheDb } from '../../db/marketCacheDb'
import type { DomainRepositories } from '../../db/repositories'
import { canonicalizeSymbol } from '../quotes/adapters'
import type { QuoteSessionClient } from '../quotes/sessionClient'

export const MARKET_BREADTH_TTL_MS = 15 * 60 * 1000 // 15 minutes
const DEFAULT_BOARD_LIMIT = 15
const EASTMONEY_REFERER = 'https://quote.eastmoney.com/'
const ADJ_PRIORITY: Readonly<Record<OhlcvAdjustmentMode, number>> = {
  qfq: 0,
  none: 1,
  hfq: 2
}

export interface MarketBreadthServiceOptions {
  sessionClient: Pick<QuoteSessionClient, 'fetch'>
  cacheDb: MarketCacheDb
  nowProvider?: () => Date
}

export type MarketBreadthReposReadAccess = Pick<DomainRepositories, 'portfolio'>

export interface GetMarketBreadthAndSectorsOptions {
  forceRefresh?: boolean
  repos?: MarketBreadthReposReadAccess | null
  locale?: AppLocale
}

interface EastMoneyClistRow {
  f12?: string | number | null
  f14?: string | null
  f3?: number | string | null
  f62?: number | string | null
  f104?: number | string | null
  f105?: number | string | null
  f128?: string | null
  f140?: string | number | null
}

interface EastMoneyClistResponse {
  rc?: number
  data?: {
    total?: number
    diff?: EastMoneyClistRow[] | Record<string, EastMoneyClistRow> | null
  } | null
}

interface RawBoardRow {
  code: string
  name: string
  kind: 'industry' | 'concept'
  changePct: number
  mainNetInflow: number | null
  leadingStockName: string | null
  leadingStockSymbol: string | null
  risingCount: number | null
  fallingCount: number | null
}

interface CachedBoardsEntry {
  fetchedAt: string
  cachedAtMs: number
  sectors: RawBoardRow[]
  concepts: RawBoardRow[]
  partialFailure: boolean
  warnings: string[]
  source: string
  coveragePct: number
}

// ---------------------------------------------------------------------------
// URL Builder & Parsing Helpers
// ---------------------------------------------------------------------------

export function buildEastMoneyBoardUrls(limit = DEFAULT_BOARD_LIMIT): {
  industryUrl: string
  conceptUrl: string
} {
  const pz = Math.max(1, Math.min(50, Math.trunc(limit)))
  const base =
    `https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=${pz}&po=1&np=1&fltt=2&invt=2&fid=f3` +
    '&fields=f12,f14,f3,f62,f104,f105,f128,f140'
  return {
    industryUrl: `${base}&fs=m:90+t:2+f:!50`,
    conceptUrl: `${base}&fs=m:90+t:3+f:!50`
  }
}

function parseFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
  return Number.isFinite(num) ? num : null
}

function parseNonEmptyString(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  const str = String(raw).trim()
  if (str.length === 0 || str === '-') return null
  return str
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function parseEastMoneyBoardRows(
  payload: EastMoneyClistResponse,
  kind: 'industry' | 'concept',
  limit = DEFAULT_BOARD_LIMIT
): { ok: boolean; rows: RawBoardRow[]; reason: string | null } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, rows: [], reason: `Empty ${kind} board response` }
  }
  if (payload.rc !== undefined && payload.rc !== 0) {
    return { ok: false, rows: [], reason: `EastMoney ${kind} board error rc=${payload.rc}` }
  }
  const diff = payload.data?.diff
  if (!diff || typeof diff !== 'object') {
    return { ok: false, rows: [], reason: `EastMoney ${kind} board returned null diff` }
  }

  const rawList: EastMoneyClistRow[] = Array.isArray(diff) ? diff : Object.values(diff)
  const parsed: RawBoardRow[] = []
  const seenCodes = new Set<string>()

  for (const row of rawList) {
    if (!row || typeof row !== 'object') continue
    const code = parseNonEmptyString(row.f12)
    if (!code || seenCodes.has(code)) continue
    seenCodes.add(code)

    const name = parseNonEmptyString(row.f14) ?? code
    const changePctRaw = parseFiniteNumber(row.f3)
    const mainNetInflowRaw = parseFiniteNumber(row.f62)
    const risingRaw = parseFiniteNumber(row.f104)
    const fallingRaw = parseFiniteNumber(row.f105)
    const leadingStockName = parseNonEmptyString(row.f128)
    const rawLeadingSym = parseNonEmptyString(row.f140)
    const leadingStockSymbol = rawLeadingSym ? canonicalizeSymbol(rawLeadingSym, 'CN_A') : null

    parsed.push({
      code,
      name,
      kind,
      changePct: changePctRaw !== null ? roundTo(changePctRaw, 2) : 0,
      mainNetInflow: mainNetInflowRaw !== null ? Math.round(mainNetInflowRaw) : null,
      leadingStockName,
      leadingStockSymbol,
      risingCount: risingRaw !== null && risingRaw >= 0 ? Math.trunc(risingRaw) : null,
      fallingCount: fallingRaw !== null && fallingRaw >= 0 ? Math.trunc(fallingRaw) : null
    })
  }

  parsed.sort((a, b) => b.changePct - a.changePct || a.code.localeCompare(b.code))
  return { ok: true, rows: parsed.slice(0, limit), reason: null }
}

// ---------------------------------------------------------------------------
// Personal Sector Exposure Overlay Engine (Direct + Taxonomy + Look-Through)
// ---------------------------------------------------------------------------

type SectorThemeBucket =
  | 'tech_semi'
  | 'financials'
  | 'consumer'
  | 'healthcare'
  | 'energy'
  | 'metals_gold'
  | 'utilities_power'
  | 'industrial_auto'

interface ThemeRule {
  bucket: SectorThemeBucket
  boardRe: RegExp
  assetRe: RegExp
  taxonomyCodes: readonly string[]
  l4UsSectors: readonly string[]
}

const SECTOR_THEME_RULES: readonly ThemeRule[] = [
  {
    bucket: 'tech_semi',
    boardRe:
      /半导体|芯片|集成电路|电子|消费电子|光学|元件|通信|光模块|软件|计算机|互联网|人工智能|算力|机器人|科技|科创|云计算|存储|cpo|ai|gpu|tech|semi/i,
    assetRe:
      /半导体|芯片|电子|软件|科技|人工智能|算力|通信|互联网|科创|中芯|宁德|立讯|海光|寒武纪|腾讯|阿里|美团|英伟达|苹果|微软|博通|台积电|纳指|nvda|aapl|msft|avgo|tsm|amd|meta|googl|xlk|smh|qqq/i,
    taxonomyCodes: ['technology', 'tech_semi'],
    l4UsSectors: ['tech_semi']
  },
  {
    bucket: 'financials',
    boardRe: /银行|保险|证券|券商|多元金融|金融|信托|期货|地产|房地产|bank|financ|insur/i,
    assetRe:
      /银行|保险|证券|券商|金融|招商|平安|工商|建设|农业|中行|中信|兴业|摩根|伯克希尔|jpm|brk|xlf|visa|mastercard/i,
    taxonomyCodes: ['financials', 'finance'],
    l4UsSectors: ['financials']
  },
  {
    bucket: 'consumer',
    boardRe:
      /白酒|酿酒|食品|饮料|消费|家电|家用电器|零售|商贸|旅游|酒店|餐饮|纺织|服装|农林|乳业|consumer|retail|beverage/i,
    assetRe:
      /白酒|酿酒|茅台|五粮液|泸州|汾酒|伊利|美的|格力|海天|消费|食品|饮料|家电|零售|亚马逊|好市多|沃尔玛|可口可乐|amzn|cost|wmt|xly|xlp|ko|pg/i,
    taxonomyCodes: ['consumer'],
    l4UsSectors: ['consumer']
  },
  {
    bucket: 'healthcare',
    boardRe: /医药|生物|医疗|中药|化学制药|创新药|cxo|医疗器械|疫苗|健康|health|pharma|biotech/i,
    assetRe:
      /医药|医疗|生物|制药|中药|恒瑞|迈瑞|药明|片仔癀|爱尔|礼来|联合健康|强生|艾伯维|lly|unh|jnj|xlv|abbv/i,
    taxonomyCodes: ['healthcare'],
    l4UsSectors: ['healthcare']
  },
  {
    bucket: 'energy',
    boardRe: /煤炭|石油|石化|油气|天然气|能源|页岩|energy|oil|coal/i,
    assetRe: /煤炭|石油|石化|油气|能源|神华|中石油|中石化|中海油|埃克森|雪佛龙|xom|cvx|xle/i,
    taxonomyCodes: ['energy'],
    l4UsSectors: ['energy_industrial']
  },
  {
    bucket: 'metals_gold',
    boardRe: /黄金|贵金属|有色|小金属|铜|铝|稀土|锂矿|矿业|gold|metal|mining/i,
    assetRe: /黄金|金价|贵金属|紫金|有色|铜|稀土|矿业|gld|518880|au99/i,
    taxonomyCodes: ['gold'],
    l4UsSectors: []
  },
  {
    bucket: 'utilities_power',
    boardRe: /电力|公用事业|水电|核电|火电|电网|绿电|燃气|红利|高股息|utilit|power|dividend/i,
    assetRe: /电力|水电|核电|公用|长江电力|华能|国电|红利|股息|schd|xlu|vym|510880/i,
    taxonomyCodes: ['dividend'],
    l4UsSectors: ['dividend_defensive']
  },
  {
    bucket: 'industrial_auto',
    boardRe:
      /汽车|新能源车|电池|锂电|光伏|风电|储能|机械|工程机械|军工|航天|航空|船舶|航运|基建|建筑|化工|钢铁|制造|工业|industrial|machinery|auto/i,
    assetRe:
      /汽车|新能源|电池|锂电|光伏|风电|机械|军工|航天|船舶|工业|制造|比亚迪|宁德|隆基|三一|卡特彼勒|cat|xli/i,
    taxonomyCodes: ['industrial_cycle', 'industrial'],
    l4UsSectors: ['energy_industrial']
  }
]

function extractBoardCoreKeywords(boardName: string): string[] {
  const cleaned = boardName
    .replace(/（.*?）|\(.*?\)/g, '')
    .replace(/行业|概念|板块|主题|指数|Ⅱ|Ⅲ|Ⅰ/g, '')
    .trim()
  const tokens = cleaned
    .split(/[\s/+·\-_,，、]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
  if (cleaned.length >= 2 && !tokens.includes(cleaned)) {
    tokens.unshift(cleaned)
  }
  return tokens
}

function resolveBoardThemeBuckets(boardName: string): Set<SectorThemeBucket> {
  const matched = new Set<SectorThemeBucket>()
  for (const rule of SECTOR_THEME_RULES) {
    if (rule.boardRe.test(boardName)) {
      matched.add(rule.bucket)
    }
  }
  return matched
}

function isBroadMarketIndexInstrument(symbol: string, name: string): boolean {
  const norm = symbol.trim().toUpperCase()
  if (norm === '510300' || norm === '510500' || norm === 'SPY' || norm === '2800' || norm === '02800') {
    return true
  }
  return /沪深300|中证500|中证1000|标普500|盈富基金|全指|宽基/i.test(name)
}

interface DirectHoldingOverlayEntry {
  assetId: string
  symbol: string
  normKey: string
  name: string
  market: Market
  weightBps: number
  isFundOrEtf: boolean
  taxonomyCodes: Set<string>
  taxonomyNames: string[]
  themeBuckets: Set<SectorThemeBucket>
}

interface PersonalOverlayContext {
  directEntries: DirectHoldingOverlayEntry[]
  lookthrough: LookthroughResult | null
}

function buildPersonalOverlayContext(
  repos: MarketBreadthReposReadAccess | null | undefined
): PersonalOverlayContext {
  if (!repos?.portfolio) {
    return { directEntries: [], lookthrough: null }
  }

  let positions: ComputedPosition[] = []
  try {
    positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
  } catch {
    return { directEntries: [], lookthrough: null }
  }

  const activePositions = positions.filter(
    (p) =>
      !p.asset.archived &&
      p.includeInInvestment &&
      !isNonInvestmentAssetClass(p.asset.assetClass) &&
      (p.marketValueBaseMinor ?? 0) > 0
  )

  let totalMv = 0
  for (const pos of activePositions) {
    totalMv += pos.marketValueBaseMinor ?? 0
  }
  if (totalMv <= 0) {
    return { directEntries: [], lookthrough: null }
  }

  let taxonomy: TaxonomyOverviewResult | null = null
  try {
    if (typeof repos.portfolio.listTaxonomy === 'function') {
      taxonomy = repos.portfolio.listTaxonomy()
    }
  } catch {
    taxonomy = null
  }

  const nodeById = new Map<string, { code: string; name: string }>()
  if (taxonomy) {
    for (const node of taxonomy.nodes) {
      nodeById.set(node.id, { code: node.code.toLowerCase(), name: node.name })
    }
  }

  const taxonomyByAsset = new Map<string, { codes: Set<string>; names: string[] }>()
  if (taxonomy) {
    for (const assign of taxonomy.assignments) {
      const node = nodeById.get(assign.nodeId)
      if (!node) continue
      let entry = taxonomyByAsset.get(assign.assetId)
      if (!entry) {
        entry = { codes: new Set<string>(), names: [] }
        taxonomyByAsset.set(assign.assetId, entry)
      }
      entry.codes.add(node.code)
      entry.names.push(node.name)
    }
  }

  const directEntries: DirectHoldingOverlayEntry[] = activePositions.map((pos) => {
    const mv = pos.marketValueBaseMinor ?? 0
    const weightBps = Math.round((mv / totalMv) * 10_000)
    const normKey = normalizeUnderlyingKey(pos.asset.symbol, pos.asset.market)
    const taxInfo = taxonomyByAsset.get(pos.assetId)
    const taxonomyCodes = taxInfo?.codes ?? new Set<string>()
    const taxonomyNames = taxInfo?.names ?? []

    const themeBuckets = new Set<SectorThemeBucket>()
    const isBroad = isBroadMarketIndexInstrument(pos.asset.symbol, pos.asset.name)
    const l4Def = findBuiltinL4SectorDefinition(pos.asset.symbol, pos.asset.market)

    if (!isBroad) {
      for (const rule of SECTOR_THEME_RULES) {
        const matchesTax = rule.taxonomyCodes.some((c) => taxonomyCodes.has(c))
        const matchesL4 = l4Def !== null && rule.l4UsSectors.includes(l4Def.usSector)
        const matchesName = rule.assetRe.test(pos.asset.name) || rule.assetRe.test(pos.asset.symbol)
        if (matchesTax || matchesL4 || matchesName) {
          themeBuckets.add(rule.bucket)
        }
      }
    } else if (taxonomyCodes.size > 0) {
      // Allow explicit user-assigned sector taxonomy on broad funds if not 'broad_multi'
      for (const rule of SECTOR_THEME_RULES) {
        if (rule.taxonomyCodes.some((c) => taxonomyCodes.has(c))) {
          themeBuckets.add(rule.bucket)
        }
      }
    }

    const isFundOrEtf =
      pos.asset.assetClass === 'etf' ||
      pos.asset.assetClass === 'mutual_fund' ||
      pos.asset.market === 'CN_ETF' ||
      pos.asset.market === 'CN_OTC_FUND'

    return {
      assetId: pos.assetId,
      symbol: pos.asset.symbol,
      normKey,
      name: pos.asset.name,
      market: pos.asset.market,
      weightBps,
      isFundOrEtf,
      taxonomyCodes,
      taxonomyNames,
      themeBuckets
    }
  })

  let lookthrough: LookthroughResult | null = null
  try {
    if (typeof repos.portfolio.computeLookthrough === 'function') {
      lookthrough = repos.portfolio.computeLookthrough({
        scope: 'investment',
        groupScopeKey: 'ALL'
      })
    }
  } catch {
    lookthrough = null
  }

  return { directEntries, lookthrough }
}

function applyPersonalSectorOverlay(
  rows: readonly RawBoardRow[],
  overlay: PersonalOverlayContext
): SectorBoardRankingItem[] {
  return rows.map((board) => {
    if (overlay.directEntries.length === 0 && !overlay.lookthrough) {
      return {
        ...board,
        userExposureBps: 0,
        userDirectSymbols: [],
        userLookThroughOverlap: false
      }
    }

    const leadingKey = board.leadingStockSymbol
      ? normalizeUnderlyingKey(board.leadingStockSymbol, 'CN_A')
      : null
    const leadingNameLower = board.leadingStockName?.toLowerCase() ?? null
    const boardKeywords = extractBoardCoreKeywords(board.name)
    const boardBuckets = resolveBoardThemeBuckets(board.name)

    let directBps = 0
    const directSymbols: string[] = []
    const matchedDirectSymbolSet = new Set<string>()
    const matchedDirectFundKeys = new Set<string>()

    for (const pos of overlay.directEntries) {
      let matched = false
      if (leadingKey && pos.normKey === leadingKey) {
        matched = true
      } else if (leadingNameLower && pos.name.toLowerCase().includes(leadingNameLower)) {
        matched = true
      } else {
        const posNameLower = pos.name.toLowerCase()
        const taxCombined = pos.taxonomyNames.join(' ').toLowerCase()
        const keywordMatch = boardKeywords.some((kw) => {
          const kwLower = kw.toLowerCase()
          return posNameLower.includes(kwLower) || taxCombined.includes(kwLower)
        })
        if (keywordMatch) {
          matched = true
        } else if (boardBuckets.size > 0) {
          for (const b of boardBuckets) {
            if (pos.themeBuckets.has(b)) {
              matched = true
              break
            }
          }
        }
      }

      if (matched) {
        directBps += pos.weightBps
        if (!matchedDirectSymbolSet.has(pos.symbol)) {
          matchedDirectSymbolSet.add(pos.symbol)
          directSymbols.push(pos.symbol)
        }
        if (pos.isFundOrEtf) {
          matchedDirectFundKeys.add(pos.normKey)
        }
      }
    }

    let indirectBps = 0
    let userLookThroughOverlap = false

    if (overlay.lookthrough) {
      for (const item of overlay.lookthrough.items) {
        if (item.indirectWeightBps <= 0) continue
        const itemKey = item.underlyingKey
        const itemNameLower = item.underlyingName.toLowerCase()
        const l4Def = findBuiltinL4SectorDefinition(item.underlyingSymbol)

        let itemMatchesBoard = false
        if (leadingKey && itemKey === leadingKey) {
          itemMatchesBoard = true
        } else if (leadingNameLower && itemNameLower.includes(leadingNameLower)) {
          itemMatchesBoard = true
        } else if (
          boardKeywords.some((kw) => itemNameLower.includes(kw.toLowerCase()))
        ) {
          itemMatchesBoard = true
        } else if (boardBuckets.size > 0) {
          for (const rule of SECTOR_THEME_RULES) {
            if (!boardBuckets.has(rule.bucket)) continue
            if (
              rule.assetRe.test(item.underlyingName) ||
              rule.assetRe.test(item.underlyingSymbol) ||
              (l4Def !== null && rule.l4UsSectors.includes(l4Def.usSector))
            ) {
              itemMatchesBoard = true
              break
            }
          }
        }

        if (!itemMatchesBoard) continue

        // Add indirect exposure only from funds NOT already counted directly as sector ETFs
        let uncountedIndirectBps = 0
        for (const contrib of item.contributors) {
          if (contrib.kind !== 'fund_indirect') continue
          const parenMatch = /\(([^)]+)\)\s*$/.exec(contrib.sourceLabel)
          const fundKey = parenMatch ? normalizeUnderlyingKey(parenMatch[1]) : null
          if (fundKey && matchedDirectFundKeys.has(fundKey)) {
            continue
          }
          uncountedIndirectBps += contrib.contributionBps
        }

        userLookThroughOverlap = true
        indirectBps += uncountedIndirectBps
      }
    }

    const userExposureBps = clamp(Math.round(directBps + indirectBps), 0, 10_000)

    return {
      ...board,
      userExposureBps,
      userDirectSymbols: directSymbols,
      userLookThroughOverlap
    }
  })
}

// ---------------------------------------------------------------------------
// Cached OHLCV Structural Market Breadth Calculation
// ---------------------------------------------------------------------------

function buildBreadthRegimeNote(
  market: 'CN_A' | 'US',
  breadthScore: number | null,
  aboveMa20Pct: number | null,
  aboveMa60Pct: number | null,
  sampleCount: number,
  locale: AppLocale
): string {
  const isEn = locale === 'en'
  const marketLabel = market === 'CN_A' ? (isEn ? 'CN A-Share' : 'A股') : isEn ? 'US Equity' : '美股'

  if (breadthScore === null) {
    return isEn
      ? `${marketLabel}: no confirmed cached OHLCV breadth sample yet; sync K-lines to compute MA20/MA60 structure.`
      : `${marketLabel}：暂无本地已确认 K 线广度样本，请先同步 K 线以计算 MA20/MA60 市场结构。`
  }

  const maParts: string[] = []
  if (aboveMa20Pct !== null) maParts.push(`MA20 ${aboveMa20Pct.toFixed(1)}%`)
  if (aboveMa60Pct !== null) maParts.push(`MA60 ${aboveMa60Pct.toFixed(1)}%`)
  const detail = maParts.length > 0 ? ` (${maParts.join(', ')}, n=${sampleCount})` : ''

  if (breadthScore >= 70) {
    return isEn
      ? `${marketLabel} broad expansion${detail}: strong trend participation across cached universe.`
      : `${marketLabel}广度强势扩散${detail}：多数样本站上中短期均线，趋势参与度较高。`
  }
  if (breadthScore >= 50) {
    return isEn
      ? `${marketLabel} constructive rotation${detail}: balanced breadth above key moving averages.`
      : `${marketLabel}结构偏暖轮动${detail}：半数以上样本维持均线上方，适合精选趋势回踩。`
  }
  if (breadthScore >= 30) {
    return isEn
      ? `${marketLabel} divergent breadth${detail}: selective structure; avoid chasing extended rallies.`
      : `${marketLabel}结构分化震荡${detail}：个股强弱分化明显，宜严控追高并关注低位支撑。`
  }
  return isEn
    ? `${marketLabel} weak defensive breadth${detail}: majority below moving averages; stay disciplined on sizing.`
    : `${marketLabel}广度走弱偏防守${detail}：多数样本承压于均线下方，宜控制仓位与回撤风险。`
}

function computeMarketBreadthFromCache(
  cacheDb: MarketCacheDb,
  market: 'CN_A' | 'US',
  boardRisingFalling: { rising: number | null; falling: number | null } | null,
  locale: AppLocale
): MarketStructureBreadthStats {
  const status = cacheDb.getStatus()
  const chosenAdjBySymbol = new Map<string, OhlcvAdjustmentMode>()

  for (const meta of status.symbols) {
    if (meta.market !== market) continue
    const rawSym = meta.symbol.trim().toUpperCase()
    if (!rawSym || rawSym.startsWith('IDX:') || rawSym.startsWith('^')) continue
    const prevAdj = chosenAdjBySymbol.get(rawSym)
    if (!prevAdj || ADJ_PRIORITY[meta.adjMode] < ADJ_PRIORITY[prevAdj]) {
      chosenAdjBySymbol.set(rawSym, meta.adjMode)
    }
  }

  let ma20Eligible = 0
  let aboveMa20 = 0
  let ma60Eligible = 0
  let aboveMa60 = 0
  let newHigh60d = 0
  let newLow60d = 0
  let ohlcvRising = 0
  let ohlcvFalling = 0
  let ohlcvFlat = 0
  let ohlcvMoveEligible = 0

  for (const [symbol, adjMode] of chosenAdjBySymbol.entries()) {
    const rawBars = cacheDb.getBars({ market, symbol, adjMode, limit: 70 })
    const confirmedCloses: number[] = []
    for (const bar of rawBars) {
      if (bar.barStatus === 'provisional') continue
      if (!Number.isFinite(bar.closeScaled) || bar.closeScaled <= 0) continue
      confirmedCloses.push(bar.closeScaled / PRICE_SCALE)
    }

    const len = confirmedCloses.length
    if (len >= 2) {
      ohlcvMoveEligible += 1
      const latest = confirmedCloses[len - 1]
      const prev = confirmedCloses[len - 2]
      const diff = latest - prev
      if (diff > 1e-9) ohlcvRising += 1
      else if (diff < -1e-9) ohlcvFalling += 1
      else ohlcvFlat += 1
    }

    if (len >= 20) {
      ma20Eligible += 1
      const latest = confirmedCloses[len - 1]
      let sum20 = 0
      for (let i = len - 20; i < len; i += 1) {
        sum20 += confirmedCloses[i]
      }
      if (latest > sum20 / 20) {
        aboveMa20 += 1
      }
    }

    if (len >= 60) {
      ma60Eligible += 1
      const latest = confirmedCloses[len - 1]
      let sum60 = 0
      let max60 = -Infinity
      let min60 = Infinity
      for (let i = len - 60; i < len; i += 1) {
        const c = confirmedCloses[i]
        sum60 += c
        if (c > max60) max60 = c
        if (c < min60) min60 = c
      }
      if (latest > sum60 / 60) {
        aboveMa60 += 1
      }
      if (max60 > min60 + 1e-9) {
        if (latest >= max60 * (1 - 1e-9)) {
          newHigh60d += 1
        }
        if (latest <= min60 * (1 + 1e-9)) {
          newLow60d += 1
        }
      }
    }
  }

  const aboveMa20Pct = ma20Eligible > 0 ? roundTo((aboveMa20 / ma20Eligible) * 100, 1) : null
  const aboveMa60Pct = ma60Eligible > 0 ? roundTo((aboveMa60 / ma60Eligible) * 100, 1) : null
  const newHigh60dCount = ma60Eligible > 0 ? newHigh60d : null
  const newLow60dCount = ma60Eligible > 0 ? newLow60d : null

  let risingCount: number | null = null
  let fallingCount: number | null = null
  let flatCount: number | null = null

  if (
    market === 'CN_A' &&
    boardRisingFalling &&
    boardRisingFalling.rising !== null &&
    boardRisingFalling.falling !== null
  ) {
    risingCount = boardRisingFalling.rising
    fallingCount = boardRisingFalling.falling
    flatCount = null
  } else if (ohlcvMoveEligible > 0) {
    risingCount = ohlcvRising
    fallingCount = ohlcvFalling
    flatCount = ohlcvFlat
  }

  let weightedSum = 0
  let weightTotal = 0
  if (aboveMa20Pct !== null) {
    weightedSum += aboveMa20Pct * 0.45
    weightTotal += 0.45
  }
  if (aboveMa60Pct !== null) {
    weightedSum += aboveMa60Pct * 0.35
    weightTotal += 0.35
  }
  if (risingCount !== null && fallingCount !== null && risingCount + fallingCount > 0) {
    const advPct = (risingCount / (risingCount + fallingCount)) * 100
    weightedSum += advPct * 0.2
    weightTotal += 0.2
  }

  const breadthScore =
    weightTotal > 0 ? clamp(Math.round(weightedSum / weightTotal), 0, 100) : null

  return {
    market,
    risingCount,
    fallingCount,
    flatCount,
    aboveMa20Pct,
    aboveMa60Pct,
    newHigh60dCount,
    newLow60dCount,
    breadthScore,
    regimeNote: buildBreadthRegimeNote(
      market,
      breadthScore,
      aboveMa20Pct,
      aboveMa60Pct,
      Math.max(ma20Eligible, ohlcvMoveEligible),
      locale
    )
  }
}

function aggregateBoardRisingFalling(
  sectors: readonly RawBoardRow[]
): { rising: number | null; falling: number | null } | null {
  let risingSum = 0
  let fallingSum = 0
  let validRows = 0
  for (const row of sectors) {
    if (row.risingCount !== null && row.fallingCount !== null) {
      risingSum += row.risingCount
      fallingSum += row.fallingCount
      validRows += 1
    }
  }
  if (validRows === 0) return null
  return { rising: risingSum, falling: fallingSum }
}

// ---------------------------------------------------------------------------
// Main Service Class
// ---------------------------------------------------------------------------

export class MarketBreadthService {
  private readonly sessionClient: Pick<QuoteSessionClient, 'fetch'>
  private readonly cacheDb: MarketCacheDb
  private readonly nowProvider: () => Date
  private boardsCache: CachedBoardsEntry | null = null

  constructor(options: MarketBreadthServiceOptions) {
    this.sessionClient = options.sessionClient
    this.cacheDb = options.cacheDb
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  public clearCache(): void {
    this.boardsCache = null
  }

  private async fetchBoardEndpoint(
    url: string,
    kind: 'industry' | 'concept'
  ): Promise<{ ok: boolean; rows: RawBoardRow[]; reason: string | null }> {
    try {
      const res = await this.sessionClient.fetch(url, {
        headers: { Referer: EASTMONEY_REFERER }
      })
      if (res.status < 200 || res.status >= 300) {
        return { ok: false, rows: [], reason: `HTTP ${res.status} on ${kind} boards` }
      }
      const payload = res.json<EastMoneyClistResponse>()
      return parseEastMoneyBoardRows(payload, kind, DEFAULT_BOARD_LIMIT)
    } catch (err) {
      return {
        ok: false,
        rows: [],
        reason: err instanceof Error ? err.message : `Failed to fetch ${kind} boards`
      }
    }
  }

  public async getBreadthAndSectors(
    options?: GetMarketBreadthAndSectorsOptions
  ): Promise<MarketBreadthAndSectorsSnapshot>
  public async getBreadthAndSectors(
    repos: MarketBreadthReposReadAccess | null | undefined,
    options?: { forceRefresh?: boolean },
    locale?: AppLocale
  ): Promise<MarketBreadthAndSectorsSnapshot>
  public async getBreadthAndSectors(
    firstArg?: GetMarketBreadthAndSectorsOptions | MarketBreadthReposReadAccess | null,
    secondArg?: { forceRefresh?: boolean },
    thirdArg?: AppLocale
  ): Promise<MarketBreadthAndSectorsSnapshot> {
    let repos: MarketBreadthReposReadAccess | null | undefined
    let forceRefresh = false
    let locale: AppLocale = getAppLocale()

    if (
      firstArg === null ||
      secondArg !== undefined ||
      thirdArg !== undefined ||
      (firstArg !== undefined && 'portfolio' in firstArg)
    ) {
      repos = firstArg as MarketBreadthReposReadAccess | null | undefined
      forceRefresh = secondArg?.forceRefresh === true
      locale = thirdArg ?? getAppLocale()
    } else if (firstArg !== undefined) {
      const opts = firstArg as GetMarketBreadthAndSectorsOptions
      repos = opts.repos
      forceRefresh = opts.forceRefresh === true
      locale = opts.locale ?? getAppLocale()
    }

    const now = this.nowProvider()
    const nowMs = now.getTime()
    const nowIso = now.toISOString()

    let rawSectors: RawBoardRow[] = []
    let rawConcepts: RawBoardRow[] = []
    let fetchedAt = nowIso
    let offlineFallback = false
    let dataQuality: MarketDataQualitySummary

    const cacheFresh =
      !forceRefresh &&
      this.boardsCache !== null &&
      nowMs - this.boardsCache.cachedAtMs < MARKET_BREADTH_TTL_MS

    if (cacheFresh && this.boardsCache) {
      rawSectors = this.boardsCache.sectors
      rawConcepts = this.boardsCache.concepts
      fetchedAt = this.boardsCache.fetchedAt
      offlineFallback = false
      dataQuality = {
        source: this.boardsCache.source,
        identityKey: 'GLOBAL:MARKET:index:BREADTH_SECTORS',
        asOfDate: this.boardsCache.fetchedAt.slice(0, 10),
        fetchedAt: this.boardsCache.fetchedAt,
        lastSuccessAt: this.boardsCache.fetchedAt,
        status: this.boardsCache.partialFailure ? 'partial' : 'fresh',
        coveragePct: this.boardsCache.coveragePct,
        warnings: [...this.boardsCache.warnings],
        failureReason: this.boardsCache.partialFailure ? this.boardsCache.warnings.join('; ') : null
      }
    } else {
      const { industryUrl, conceptUrl } = buildEastMoneyBoardUrls(DEFAULT_BOARD_LIMIT)
      const [industryRes, conceptRes] = await Promise.all([
        this.fetchBoardEndpoint(industryUrl, 'industry'),
        this.fetchBoardEndpoint(conceptUrl, 'concept')
      ])

      const succeededCount = Number(industryRes.ok) + Number(conceptRes.ok)

      if (succeededCount === 0) {
        offlineFallback = true
        const failureReason = [industryRes.reason, conceptRes.reason]
          .filter((r): r is string => Boolean(r))
          .join('; ')

        if (this.boardsCache) {
          rawSectors = this.boardsCache.sectors
          rawConcepts = this.boardsCache.concepts
          fetchedAt = this.boardsCache.fetchedAt
          dataQuality = {
            source: this.boardsCache.source,
            identityKey: 'GLOBAL:MARKET:index:BREADTH_SECTORS',
            asOfDate: this.boardsCache.fetchedAt.slice(0, 10),
            fetchedAt: nowIso,
            lastSuccessAt: this.boardsCache.fetchedAt,
            status: 'stale',
            coveragePct: this.boardsCache.coveragePct,
            warnings: [
              ...this.boardsCache.warnings,
              'Sector/concept refresh offline; serving cached board rankings'
            ],
            failureReason: failureReason || 'EastMoney board endpoints unreachable'
          }
        } else {
          rawSectors = []
          rawConcepts = []
          fetchedAt = nowIso
          dataQuality = {
            source: null,
            identityKey: 'GLOBAL:MARKET:index:BREADTH_SECTORS',
            asOfDate: null,
            fetchedAt: nowIso,
            lastSuccessAt: null,
            status: 'unavailable',
            coveragePct: 0,
            warnings: ['Sector/concept board endpoints unreachable; showing local OHLCV breadth only'],
            failureReason: failureReason || 'EastMoney board endpoints unreachable'
          }
        }
      } else {
        rawSectors = industryRes.ok ? industryRes.rows : []
        rawConcepts = conceptRes.ok ? conceptRes.rows : []
        const partialFailure = succeededCount < 2
        const warnings: string[] = []
        if (!industryRes.ok && industryRes.reason) {
          warnings.push(`Industry boards unavailable: ${industryRes.reason}`)
        }
        if (!conceptRes.ok && conceptRes.reason) {
          warnings.push(`Concept boards unavailable: ${conceptRes.reason}`)
        }
        const source = partialFailure ? 'eastmoney_partial' : 'eastmoney_push2'
        const coveragePct = Math.round((succeededCount / 2) * 100)

        this.boardsCache = {
          fetchedAt: nowIso,
          cachedAtMs: nowMs,
          sectors: rawSectors,
          concepts: rawConcepts,
          partialFailure,
          warnings,
          source,
          coveragePct
        }

        fetchedAt = nowIso
        offlineFallback = false
        dataQuality = {
          source,
          identityKey: 'GLOBAL:MARKET:index:BREADTH_SECTORS',
          asOfDate: nowIso.slice(0, 10),
          fetchedAt: nowIso,
          lastSuccessAt: nowIso,
          status: partialFailure ? 'partial' : 'fresh',
          coveragePct,
          warnings: [...warnings],
          failureReason: partialFailure ? warnings.join('; ') : null
        }
      }
    }

    const personalOverlay = buildPersonalOverlayContext(repos)
    const sectors = applyPersonalSectorOverlay(rawSectors, personalOverlay)
    const concepts = applyPersonalSectorOverlay(rawConcepts, personalOverlay)

    const cnBoardBreadth = aggregateBoardRisingFalling(rawSectors)
    const breadth: MarketStructureBreadthStats[] = [
      computeMarketBreadthFromCache(this.cacheDb, 'CN_A', cnBoardBreadth, locale),
      computeMarketBreadthFromCache(this.cacheDb, 'US', null, locale)
    ]

    return {
      fetchedAt,
      offlineFallback,
      sectors,
      concepts,
      breadth,
      dataQuality
    }
  }
}
