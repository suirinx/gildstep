import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import {
  CYQ_MAX_LOOKBACK_BARS,
  computeChipDistributionPure
} from '../../../shared/engine/chipDistribution'
import { getLatestClosedTradeDate } from '../../../shared/engine/marketCalendar'
import { buildShortTermSentimentSnapshotPure } from '../../../shared/engine/shortTermSentiment'
import type {
  ChipDistributionResult,
  DragonTigerEntry,
  LimitUpStockItem,
  Market,
  MarketDataQualitySummary,
  OhlcvAdjustmentMode,
  ShortTermSentimentSnapshot
} from '../../../shared/types/domain'
import type { MarketCacheDb } from '../../db/marketCacheDb'
import { canonicalizeSymbol } from '../quotes/adapters'
import type { QuoteSessionClient } from '../quotes/sessionClient'

export interface ShortTermDataServiceOptions {
  cacheDb: MarketCacheDb
  sessionClient: QuoteSessionClient
  nowProvider?: () => Date
}

export interface GetChipDistributionInput {
  symbol: string
  market: Market
  adjMode?: OhlcvAdjustmentMode
  bucketCount?: number
}

export interface RefreshShortTermSentimentInput {
  tradeDate?: string
}

const EASTMONEY_POOL_UT = '7eea3edcaed734bea9cbfc24409ed989'
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const EASTMONEY_REFERER = 'https://quote.eastmoney.com/'
const EASTMONEY_LHB_REFERER = 'https://data.eastmoney.com/'

interface EastMoneyPoolItem {
  c?: string | number
  n?: string
  m?: number
  p?: number | string
  zdp?: number | string
  hs?: number | string
  fund?: number | string
  fbt?: number | string
  lbt?: number | string
  zbc?: number | string
  lbc?: number | string
  hybk?: string | null
}

interface EastMoneyPoolResponse {
  rc?: number
  data?: {
    tc?: number
    total?: number
    qdate?: number | string
    pool?: EastMoneyPoolItem[]
  } | null
}

interface EastMoneyBillboardItem {
  SECURITY_CODE?: string
  SECURITY_NAME_ABBR?: string
  TRADE_DATE?: string
  CLOSE_PRICE?: number | string | null
  CHANGE_RATE?: number | string | null
  BILLBOARD_NET_AMT?: number | string | null
  BILLBOARD_BUY_AMT?: number | string | null
  BILLBOARD_SELL_AMT?: number | string | null
  EXPLANATION?: string | null
}

interface EastMoneyBillboardResponse {
  success?: boolean
  result?: {
    data?: EastMoneyBillboardItem[]
  } | null
}

function parseFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
  return Number.isFinite(num) ? num : null
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function parseEastMoneyPoolPrice(raw: unknown): number | null {
  const n = parseFiniteNumber(raw)
  if (n === null || n <= 0) return null
  // EastMoney push2ex pool endpoints encode `p` as integer milli-yuan (e.g. 12350 -> 12.35).
  const yuan = Number.isInteger(n) && n >= 100 ? n / 1000 : n
  return roundTo(yuan, 3)
}

function formatEastMoneyTime(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '' || raw === 0 || raw === '0') return null
  const str = String(raw).trim()
  if (/^\d{2}:\d{2}:\d{2}$/.test(str)) return str
  const digits = str.replace(/\D/g, '')
  if (digits.length === 0 || digits.length > 6) return null
  const padded = digits.padStart(6, '0')
  const hh = Number.parseInt(padded.slice(0, 2), 10)
  const mm = Number.parseInt(padded.slice(2, 4), 10)
  const ss = Number.parseInt(padded.slice(4, 6), 10)
  if (hh > 23 || mm > 59 || ss > 59) return null
  return `${padded.slice(0, 2)}:${padded.slice(2, 4)}:${padded.slice(4, 6)}`
}

function formatIsoDateFromCompact(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  const digits = String(raw).replace(/\D/g, '')
  if (digits.length !== 8) return null
  const iso = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`
  return ISO_DATE_RE.test(iso) ? iso : null
}

function normalizeTradeDate(inputTradeDate: string | undefined, now: Date): string {
  const trimmed = (inputTradeDate ?? '').trim()
  if (ISO_DATE_RE.test(trimmed)) return trimmed
  // P1-20: Use official holiday + close-buffer calendar instead of weekend-only rollback
  return getLatestClosedTradeDate('CN_A', now)
}

function extractValidPoolData(outcome: PromiseSettledResult<EastMoneyPoolResponse>): {
  ok: boolean
  data: NonNullable<EastMoneyPoolResponse['data']> | null
  reason: string | null
} {
  if (outcome.status !== 'fulfilled') {
    const reason =
      outcome.reason instanceof Error ? outcome.reason.message : 'Upstream pool request failed'
    return { ok: false, data: null, reason }
  }
  const payload = outcome.value
  if (payload?.rc !== undefined && payload.rc !== 0) {
    return { ok: false, data: null, reason: `EastMoney pool error rc=${payload.rc}` }
  }
  if (!payload?.data || typeof payload.data !== 'object') {
    return { ok: false, data: null, reason: 'EastMoney pool returned null data' }
  }
  return { ok: true, data: payload.data, reason: null }
}

function extractValidBillboardRows(outcome: PromiseSettledResult<EastMoneyBillboardResponse>): {
  ok: boolean
  rows: EastMoneyBillboardItem[] | undefined
  reason: string | null
} {
  if (outcome.status !== 'fulfilled') {
    const reason =
      outcome.reason instanceof Error ? outcome.reason.message : 'Upstream LHB request failed'
    return { ok: false, rows: undefined, reason }
  }
  const payload = outcome.value
  if (payload?.success === false) {
    return { ok: false, rows: undefined, reason: 'EastMoney LHB returned success=false' }
  }
  if (!payload?.result || !Array.isArray(payload.result.data)) {
    return { ok: false, rows: undefined, reason: 'EastMoney LHB returned null result' }
  }
  return { ok: true, rows: payload.result.data, reason: null }
}

function extractPoolTotalCount(
  data: NonNullable<EastMoneyPoolResponse['data']> | null,
  parsedLen: number
): number | null {
  if (!data) return null
  const rawTotal = parseFiniteNumber(data.tc ?? data.total)
  if (rawTotal !== null && rawTotal >= 0) {
    return Math.max(parsedLen, Math.trunc(rawTotal))
  }
  return parsedLen
}

function buildPartialFailureRiskNote(locale: AppLocale): string {
  if (locale === 'en') {
    return 'Partial upstream failure (limit-up or broken-board pool unavailable); seal rate and emotion phase are withheld until full breadth telemetry recovers.'
  }
  return '部分短线广度数据源拉取失败（涨停池或炸板池缺失），封板率与情绪周期已暂停判定，待数据恢复完整后再评估。'
}

function parseLimitUpPoolItems(
  pool: readonly EastMoneyPoolItem[] | undefined,
  isBrokenBoard: boolean
): LimitUpStockItem[] {
  if (!Array.isArray(pool)) return []
  const items: LimitUpStockItem[] = []
  for (const row of pool) {
    if (!row) continue
    const rawCode = row.c !== undefined && row.c !== null ? String(row.c).trim() : ''
    if (!rawCode) continue
    const symbol = canonicalizeSymbol(rawCode, 'CN_A')
    const name = typeof row.n === 'string' && row.n.trim().length > 0 ? row.n.trim() : symbol
    const changePctRaw = parseFiniteNumber(row.zdp)
    const turnoverRaw = parseFiniteNumber(row.hs)
    const sealedRaw = parseFiniteNumber(row.fund)
    const reopenRaw = parseFiniteNumber(row.zbc)
    const boardsRaw = parseFiniteNumber(row.lbc)
    const rawIndustry = typeof row.hybk === 'string' ? row.hybk.trim() : ''

    items.push({
      symbol,
      name,
      market: 'CN_A',
      changePct: changePctRaw !== null ? roundTo(changePctRaw, 2) : 0,
      latestPrice: parseEastMoneyPoolPrice(row.p),
      consecutiveBoards: isBrokenBoard ? 0 : Math.max(1, Math.trunc(boardsRaw ?? 1)),
      firstSealTime: formatEastMoneyTime(row.fbt),
      lastSealTime: isBrokenBoard ? null : formatEastMoneyTime(row.lbt),
      reopenCount: Math.max(isBrokenBoard ? 1 : 0, Math.trunc(reopenRaw ?? (isBrokenBoard ? 1 : 0))),
      turnoverRatePct: turnoverRaw !== null ? roundTo(turnoverRaw, 2) : null,
      sealedAmountYuan: isBrokenBoard ? null : sealedRaw !== null ? Math.round(sealedRaw) : null,
      industryOrTheme: rawIndustry.length > 0 && rawIndustry !== '-' ? rawIndustry : null,
      isBrokenBoard
    })
  }
  return items
}

function deriveDragonTigerSeatTags(
  explanation: string,
  netBuyYuan: number | null,
  locale: AppLocale
): string[] {
  const tags: string[] = []
  const isEn = locale === 'en'

  if (netBuyYuan !== null && netBuyYuan >= 50_000_000) {
    tags.push(isEn ? 'Net Buy >= 50M' : '大额净买')
  } else if (netBuyYuan !== null && netBuyYuan <= -50_000_000) {
    tags.push(isEn ? 'Net Sell >= 50M' : '大额净卖')
  }

  if (/机构/.test(explanation)) {
    tags.push(isEn ? 'Institution' : '机构席位')
  }
  if (/沪股通|深股通|北向/.test(explanation)) {
    tags.push(isEn ? 'Northbound' : '北向席位')
  }
  if (/三天|三日|3个交易日/.test(explanation)) {
    tags.push(isEn ? '3-Day List' : '三日榜单')
  }
  if (/换手/.test(explanation)) {
    tags.push(isEn ? 'High Turnover' : '高换手')
  } else if (/振幅/.test(explanation)) {
    tags.push(isEn ? 'High Amplitude' : '高振幅')
  } else if (/跌幅/.test(explanation)) {
    tags.push(isEn ? 'Downside Anomaly' : '跌幅异动')
  } else if (/涨幅/.test(explanation)) {
    tags.push(isEn ? 'Upside Anomaly' : '涨幅异动')
  }

  return Array.from(new Set(tags)).slice(0, 3)
}

function parseDragonTigerEntries(
  rows: readonly EastMoneyBillboardItem[] | undefined,
  targetTradeDate: string,
  locale: AppLocale
): DragonTigerEntry[] {
  if (!Array.isArray(rows)) return []
  const byKey = new Map<string, DragonTigerEntry>()

  for (const row of rows) {
    if (!row || typeof row.SECURITY_CODE !== 'string' || row.SECURITY_CODE.trim().length === 0) {
      continue
    }
    const rawDate = typeof row.TRADE_DATE === 'string' ? row.TRADE_DATE.trim().slice(0, 10) : ''
    // P1-20: Strictly filter LHB rows to the target tradeDate when rows carry explicit dates
    if (ISO_DATE_RE.test(rawDate) && rawDate !== targetTradeDate) {
      continue
    }
    const symbol = canonicalizeSymbol(row.SECURITY_CODE, 'CN_A')
    const name =
      typeof row.SECURITY_NAME_ABBR === 'string' && row.SECURITY_NAME_ABBR.trim().length > 0
        ? row.SECURITY_NAME_ABBR.trim()
        : symbol
    const tradeDate = ISO_DATE_RE.test(rawDate) ? rawDate : targetTradeDate
    const closeRaw = parseFiniteNumber(row.CLOSE_PRICE)
    const changeRaw = parseFiniteNumber(row.CHANGE_RATE)
    const netBuyRaw = parseFiniteNumber(row.BILLBOARD_NET_AMT)
    const buyRaw = parseFiniteNumber(row.BILLBOARD_BUY_AMT)
    const sellRaw = parseFiniteNumber(row.BILLBOARD_SELL_AMT)
    const reason =
      typeof row.EXPLANATION === 'string' && row.EXPLANATION.trim().length > 0
        ? row.EXPLANATION.trim()
        : '-'

    const entry: DragonTigerEntry = {
      tradeDate,
      symbol,
      name,
      market: 'CN_A',
      changePct: changeRaw !== null ? roundTo(changeRaw, 2) : null,
      closePrice: closeRaw !== null && closeRaw > 0 ? roundTo(closeRaw, 3) : null,
      netBuyYuan: netBuyRaw !== null ? Math.round(netBuyRaw) : null,
      buyAmountYuan: buyRaw !== null ? Math.round(buyRaw) : null,
      sellAmountYuan: sellRaw !== null ? Math.round(sellRaw) : null,
      reason,
      seatTags: deriveDragonTigerSeatTags(reason, netBuyRaw, locale)
    }

    const dedupeKey = `${tradeDate}:${symbol}`
    const existing = byKey.get(dedupeKey)
    if (!existing) {
      byKey.set(dedupeKey, entry)
    } else if (Math.abs(entry.netBuyYuan ?? 0) > Math.abs(existing.netBuyYuan ?? 0)) {
      byKey.set(dedupeKey, entry)
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const dateDiff = b.tradeDate.localeCompare(a.tradeDate)
    if (dateDiff !== 0) return dateDiff
    return (b.netBuyYuan ?? Number.NEGATIVE_INFINITY) - (a.netBuyYuan ?? Number.NEGATIVE_INFINITY)
  })
}

export function buildEastMoneyShortTermUrls(compactDate: string): {
  ztUrl: string
  zbUrl: string
  dtUrl: string
  lhbUrl: string
} {
  return {
    ztUrl: `https://push2ex.eastmoney.com/getTopicZTPool?ut=${EASTMONEY_POOL_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=150&sort=lbc:desc&date=${compactDate}`,
    zbUrl: `https://push2ex.eastmoney.com/getTopicZBPool?ut=${EASTMONEY_POOL_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=150&sort=fbt:asc&date=${compactDate}`,
    dtUrl: `https://push2ex.eastmoney.com/getTopicDTPool?ut=${EASTMONEY_POOL_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=150&sort=fund:asc&date=${compactDate}`,
    lhbUrl:
      'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_DAILYBILLBOARD_DETAILSNEW&columns=SECURITY_CODE,SECURITY_NAME_ABBR,TRADE_DATE,CLOSE_PRICE,CHANGE_RATE,BILLBOARD_NET_AMT,BILLBOARD_BUY_AMT,BILLBOARD_SELL_AMT,EXPLANATION&pageNumber=1&pageSize=30&sortColumns=TRADE_DATE,BILLBOARD_NET_AMT&sortTypes=-1,-1'
  }
}

/**
 * Main-process data service for v0.13.0 CYQ chip distribution & short-term A-share
 * limit-up / broken-board / limit-down / Dragon-Tiger List sentiment telemetry.
 * All public network traffic strictly passes through proxy-isolated `QuoteSessionClient`.
 */
export class ShortTermDataService {
  private readonly cacheDb: MarketCacheDb
  private readonly sessionClient: QuoteSessionClient
  private readonly nowProvider: () => Date
  private cachedSentiment: ShortTermSentimentSnapshot | null = null

  constructor(options: ShortTermDataServiceOptions) {
    this.cacheDb = options.cacheDb
    this.sessionClient = options.sessionClient
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  public getChipDistribution(input: GetChipDistributionInput): ChipDistributionResult {
    const canonical = canonicalizeSymbol(input.symbol, input.market)
    const bars = this.cacheDb
      .getBars({
        market: input.market,
        symbol: canonical,
        adjMode: input.adjMode,
        limit: CYQ_MAX_LOOKBACK_BARS + 5
      })
      .filter((bar) => bar.barStatus !== 'provisional')
      .slice(-CYQ_MAX_LOOKBACK_BARS)

    return computeChipDistributionPure({
      symbol: canonical,
      market: input.market,
      bars,
      bucketCount: input.bucketCount
    })
  }

  public getCachedSentiment(): ShortTermSentimentSnapshot | null {
    return this.cachedSentiment
  }

  private async fetchJson<T>(url: string, referer: string): Promise<T> {
    const res = await this.sessionClient.fetch(url, {
      headers: { Referer: referer }
    })
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} from ${url}`)
    }
    return res.json<T>()
  }

  public async refreshSentiment(
    input?: RefreshShortTermSentimentInput,
    locale: AppLocale = getAppLocale()
  ): Promise<ShortTermSentimentSnapshot> {
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const requestedTradeDate = normalizeTradeDate(input?.tradeDate, now)
    const compactDate = requestedTradeDate.replace(/-/g, '')
    const { ztUrl, zbUrl, dtUrl, lhbUrl } = buildEastMoneyShortTermUrls(compactDate)

    const [ztRes, zbRes, dtRes, lhbRes] = await Promise.allSettled([
      this.fetchJson<EastMoneyPoolResponse>(ztUrl, EASTMONEY_REFERER),
      this.fetchJson<EastMoneyPoolResponse>(zbUrl, EASTMONEY_REFERER),
      this.fetchJson<EastMoneyPoolResponse>(dtUrl, EASTMONEY_REFERER),
      this.fetchJson<EastMoneyBillboardResponse>(lhbUrl, EASTMONEY_LHB_REFERER)
    ])

    // P1-20: Validate EastMoney rc === 0 and non-null data on every pool endpoint
    const zt = extractValidPoolData(ztRes)
    const zb = extractValidPoolData(zbRes)
    const dt = extractValidPoolData(dtRes)
    const lhb = extractValidBillboardRows(lhbRes)

    const succeededCount = Number(zt.ok) + Number(zb.ok) + Number(dt.ok) + Number(lhb.ok)

    // All 4 endpoints failed (offline / proxy blocked / upstream rc!=0 / null data): never throw!
    if (succeededCount === 0) {
      if (this.cachedSentiment) {
        const priorWarnings = this.cachedSentiment.dataQuality?.warnings ?? []
        const staleQuality: MarketDataQualitySummary = {
          source: this.cachedSentiment.source,
          identityKey: 'CN_A:SHSZ:index:SHORT_TERM_SENTIMENT',
          asOfDate: this.cachedSentiment.tradeDate,
          fetchedAt,
          lastSuccessAt: this.cachedSentiment.fetchedAt,
          status: 'stale',
          coveragePct: this.cachedSentiment.dataQuality?.coveragePct ?? 100,
          warnings: [
            ...priorWarnings,
            'Short-term sentiment refresh offline; serving cached snapshot'
          ],
          failureReason: 'All short-term sentiment sources failed'
        }
        const degradedCached: ShortTermSentimentSnapshot = {
          ...this.cachedSentiment,
          offlineFallback: true,
          partialSourceFailure: true,
          fetchedAt,
          dataQuality: staleQuality
        }
        this.cachedSentiment = degradedCached
        return degradedCached
      }

      const emptyOffline = buildShortTermSentimentSnapshotPure({
        tradeDate: requestedTradeDate,
        limitUpStocks: [],
        brokenBoardStocks: [],
        limitDownCount: 0,
        dragonTigerList: [],
        source: 'offline_fallback',
        offlineFallback: true,
        locale,
        fetchedAt
      })
      const unavailableSnapshot: ShortTermSentimentSnapshot = {
        ...emptyOffline,
        limitUpTotalCount: null,
        brokenBoardTotalCount: null,
        partialSourceFailure: true,
        dataQuality: {
          source: null,
          identityKey: 'CN_A:SHSZ:index:SHORT_TERM_SENTIMENT',
          asOfDate: null,
          fetchedAt,
          lastSuccessAt: null,
          status: 'unavailable',
          coveragePct: 0,
          warnings: ['All short-term sentiment sources failed to load'],
          failureReason: 'All short-term sentiment sources failed to load'
        }
      }
      this.cachedSentiment = unavailableSnapshot
      return unavailableSnapshot
    }

    const ztData = zt.data
    const zbData = zb.data
    const dtData = dt.data
    const lhbRows = lhb.rows

    const effectiveTradeDate =
      formatIsoDateFromCompact(ztData?.qdate) ??
      formatIsoDateFromCompact(zbData?.qdate) ??
      formatIsoDateFromCompact(dtData?.qdate) ??
      requestedTradeDate

    const limitUpStocks = parseLimitUpPoolItems(ztData?.pool, false)
    const brokenBoardStocks = parseLimitUpPoolItems(zbData?.pool, true)
    const limitUpTotalCount = zt.ok ? extractPoolTotalCount(ztData, limitUpStocks.length) : null
    const brokenBoardTotalCount = zb.ok
      ? extractPoolTotalCount(zbData, brokenBoardStocks.length)
      : null

    const dtPoolLen = Array.isArray(dtData?.pool) ? dtData.pool.length : 0
    const dtTotal = extractPoolTotalCount(dtData, dtPoolLen)
    const limitDownCount = dtTotal !== null ? dtTotal : dtPoolLen
    const dragonTigerList = parseDragonTigerEntries(lhbRows, effectiveTradeDate, locale)

    const partialSourceFailure = succeededCount < 4
    const sealDenominatorFailed = !zt.ok || !zb.ok

    const baseSnapshot = buildShortTermSentimentSnapshotPure({
      tradeDate: effectiveTradeDate,
      limitUpStocks,
      brokenBoardStocks,
      limitDownCount,
      dragonTigerList,
      source: partialSourceFailure ? 'eastmoney_partial_fallback' : 'eastmoney_public',
      offlineFallback: partialSourceFailure,
      locale,
      fetchedAt
    })

    const failedSources: string[] = []
    if (!zt.ok) failedSources.push('limit_up_pool')
    if (!zb.ok) failedSources.push('broken_board_pool')
    if (!dt.ok) failedSources.push('limit_down_pool')
    if (!lhb.ok) failedSources.push('dragon_tiger_list')

    const warnings: string[] = []
    if (failedSources.length > 0) {
      warnings.push(`Partial short-term source failure: ${failedSources.join(', ')}`)
    }
    if (sealDenominatorFailed) {
      warnings.push(
        'Seal rate and emotion phase withheld because limit-up or broken-board pool failed'
      )
    }
    if (limitUpTotalCount !== null && limitUpTotalCount > limitUpStocks.length) {
      warnings.push(
        `Limit-up pool truncated to ${limitUpStocks.length}/${limitUpTotalCount} items`
      )
    }
    if (brokenBoardTotalCount !== null && brokenBoardTotalCount > brokenBoardStocks.length) {
      warnings.push(
        `Broken-board pool truncated to ${brokenBoardStocks.length}/${brokenBoardTotalCount} items`
      )
    }

    const dataQuality: MarketDataQualitySummary = {
      source: baseSnapshot.source,
      identityKey: 'CN_A:SHSZ:index:SHORT_TERM_SENTIMENT',
      asOfDate: effectiveTradeDate,
      fetchedAt,
      lastSuccessAt: fetchedAt,
      status: partialSourceFailure ? 'partial' : 'fresh',
      coveragePct: Math.round((succeededCount / 4) * 100),
      warnings,
      failureReason: failedSources.length > 0 ? `Failed sources: ${failedSources.join(', ')}` : null
    }

    // P1-20: Never fabricate 100% seal rate or climax phase when denominator/numerator pool failed!
    const snapshot: ShortTermSentimentSnapshot = sealDenominatorFailed
      ? {
          ...baseSnapshot,
          sealRatePct: null,
          brokenBoardRatePct: null,
          emotionPhase: 'insufficient',
          emotionScore: 0,
          riskDisciplineNote: buildPartialFailureRiskNote(locale),
          limitUpTotalCount,
          brokenBoardTotalCount,
          partialSourceFailure: true,
          dataQuality
        }
      : {
          ...baseSnapshot,
          limitUpTotalCount,
          brokenBoardTotalCount,
          partialSourceFailure,
          dataQuality
        }

    this.cachedSentiment = snapshot
    return snapshot
  }
}
