// Wave C Public Market Intelligence & Pure Portfolio Analytics Helpers for Gildstep.
// Outbound network requests NEVER include user ledger, account, or holding data.
// Reference valuations are strictly isolated from official NAV/ledger/TWR/XIRR.

import { EXPANDED_QDII_FUND_CATALOG } from '../../../shared/engine/marketIntelligencePack'
import { PRICE_SCALE, QTY_SCALE } from '../../../shared/engine/money'
import type { QuoteSessionClient } from './sessionClient'

// ============================================================================
// C01 + C07: QDII / OTC Multi-Session Reference Valuation & Deviation Stats
// ============================================================================

export type QdiiEstimateSession =
  | 'pre_market'
  | 'intraday'
  | 'after_hours'
  | 'overnight'
  | 'close_estimate'

export type OfficialNavStatus = 'pending' | 'updated'
export type QdiiEstimateDataQuality =
  | 'CONFIRMED'
  | 'REALTIME_ESTIMATE'
  | 'DELAYED'
  | 'CACHED'
  | 'PARTIAL'
  | 'UNAVAILABLE'

export interface QdiiReferenceEstimate {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  quoteKind: 'reference_estimate'
  isOfficialNav: false
  session: QdiiEstimateSession
  estimatedNavScaled: number
  prevOfficialNavScaled: number
  estimatedChangeBps: number
  estimatedHoldingPnlMinor: number
  holdingReturnBps: number
  ytdReturnBps: number
  coverageBps: number
  disclosureDate: string
  fxPair: string
  fxChangeBps: number
  asOfBeijingTime: string
  officialNavStatus: OfficialNavStatus
  isUsdShare?: boolean
  dataQuality?: QdiiEstimateDataQuality
  unavailableReason?: string | null
  aggregatedAccountCount?: number
  holdingValueMinor?: number | null
}

export interface EstimateDeviationRecord {
  fundCode: string
  fundName?: string
  tradeDate: string
  session: QdiiEstimateSession
  estimatedChangeBps: number
  officialChangeBps: number
  deviationBps?: number
}

export interface EstimateDeviationStats {
  sampleCount: number
  maeBps: number
  biasBps: number
  within50BpsHitRatePct: number
  maxAbsDeviationBps: number
}

export interface QdiiConstituentMove {
  symbol?: string
  weightBps: number
  changeBps: number
}

export interface BuildQdiiReferenceEstimateInput {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  session: QdiiEstimateSession
  prevOfficialNavScaled: number
  constituents: readonly QdiiConstituentMove[]
  fxPair?: string
  fxChangeBps?: number
  holdingValueMinor?: number
  sharesScaled?: number
  holdingReturnBps?: number
  ytdReturnBps?: number
  disclosureDate: string
  asOfBeijingTime?: string
  locale?: 'zh-CN' | 'en'
  officialNavStatus?: OfficialNavStatus
  currencyMinorFactor?: number
  isUsdShare?: boolean
  dataQuality?: QdiiEstimateDataQuality
  unavailableReason?: string | null
}

export function formatBeijingTimestamp(
  date: Date = new Date(),
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  const bjtMs = date.getTime() + 8 * 60 * 60 * 1000
  const bjt = new Date(bjtMs)
  const y = bjt.getUTCFullYear()
  const m = String(bjt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(bjt.getUTCDate()).padStart(2, '0')
  const hh = String(bjt.getUTCHours()).padStart(2, '0')
  const mm = String(bjt.getUTCMinutes()).padStart(2, '0')
  return locale === 'en' ? `${y}-${m}-${d} ${hh}:${mm} BJT` : `北京时间 ${hh}:${mm}`
}

export function buildQdiiReferenceEstimate(
  input: BuildQdiiReferenceEstimateInput
): QdiiReferenceEstimate {
  const safePrevNav = Number.isFinite(input.prevOfficialNavScaled)
    ? Math.max(0, Math.round(input.prevOfficialNavScaled))
    : 0

  let rawCoverage = 0
  let weightedMoveSum = 0
  for (const item of input.constituents) {
    if (!Number.isFinite(item.weightBps) || item.weightBps <= 0) continue
    if (!Number.isFinite(item.changeBps)) continue
    rawCoverage += item.weightBps
    weightedMoveSum += item.weightBps * item.changeBps
  }

  const coverageBps = Math.min(10_000, Math.max(0, Math.round(rawCoverage)))
  const equityChangeBps = rawCoverage > 0 ? weightedMoveSum / rawCoverage : 0
  const fxChangeBps = Number.isFinite(input.fxChangeBps ?? 0)
    ? Math.round(input.fxChangeBps ?? 0)
    : 0

  // Compound equity move with FX move: (1 + r_eq) * (1 + r_fx) - 1
  const combinedRatio =
    (1 + equityChangeBps / 10_000) * (1 + fxChangeBps / 10_000) - 1
  const estimatedChangeBps = Math.round(combinedRatio * 10_000)
  const estimatedNavScaled = Math.max(
    0,
    Math.round(safePrevNav * (1 + estimatedChangeBps / 10_000))
  )

  let estimatedHoldingPnlMinor = 0
  if (
    typeof input.holdingValueMinor === 'number' &&
    Number.isFinite(input.holdingValueMinor)
  ) {
    estimatedHoldingPnlMinor = Math.round(
      (input.holdingValueMinor * estimatedChangeBps) / 10_000
    )
  } else if (
    typeof input.sharesScaled === 'number' &&
    Number.isFinite(input.sharesScaled)
  ) {
    const minorFactor = input.currencyMinorFactor ?? 100
    const shares = input.sharesScaled / QTY_SCALE
    const deltaNav = (estimatedNavScaled - safePrevNav) / PRICE_SCALE
    estimatedHoldingPnlMinor = Math.round(shares * deltaNav * minorFactor)
  }

  const derivedQuality: QdiiEstimateDataQuality =
    input.dataQuality ??
    (input.unavailableReason || coverageBps === 0
      ? 'UNAVAILABLE'
      : coverageBps < 3000
        ? 'PARTIAL'
        : 'REALTIME_ESTIMATE')

  return {
    fundCode: input.fundCode.trim(),
    fundName: input.fundName.trim(),
    fundNameZh: input.fundNameZh?.trim() || undefined,
    fundNameEn: input.fundNameEn?.trim() || undefined,
    quoteKind: 'reference_estimate',
    isOfficialNav: false,
    session: input.session,
    estimatedNavScaled: derivedQuality === 'UNAVAILABLE' ? safePrevNav : estimatedNavScaled,
    prevOfficialNavScaled: safePrevNav,
    estimatedChangeBps: derivedQuality === 'UNAVAILABLE' ? 0 : estimatedChangeBps,
    estimatedHoldingPnlMinor: derivedQuality === 'UNAVAILABLE' ? 0 : estimatedHoldingPnlMinor,
    holdingReturnBps: Math.round(input.holdingReturnBps ?? 0),
    ytdReturnBps: Math.round(input.ytdReturnBps ?? 0),
    coverageBps,
    disclosureDate: input.disclosureDate,
    fxPair: input.fxPair ?? 'USD/CNY',
    fxChangeBps,
    asOfBeijingTime: input.asOfBeijingTime ?? formatBeijingTimestamp(new Date(), input.locale ?? 'zh-CN'),
    officialNavStatus: input.officialNavStatus ?? 'pending',
    isUsdShare: input.isUsdShare,
    dataQuality: derivedQuality,
    unavailableReason:
      input.unavailableReason ?? (coverageBps === 0 ? 'MISSING_CONSTITUENT_QUOTES' : null)
  }
}

export function computeEstimateDeviationStats(
  records: readonly EstimateDeviationRecord[]
): EstimateDeviationStats {
  if (records.length === 0) {
    return {
      sampleCount: 0,
      maeBps: 0,
      biasBps: 0,
      within50BpsHitRatePct: 0,
      maxAbsDeviationBps: 0
    }
  }

  let sumAbs = 0
  let sumSigned = 0
  let within50Count = 0
  let maxAbs = 0

  for (const rec of records) {
    const dev =
      typeof rec.deviationBps === 'number' && Number.isFinite(rec.deviationBps)
        ? rec.deviationBps
        : rec.estimatedChangeBps - rec.officialChangeBps
    const absDev = Math.abs(dev)
    sumAbs += absDev
    sumSigned += dev
    if (absDev <= 50) within50Count += 1
    if (absDev > maxAbs) maxAbs = absDev
  }

  const count = records.length
  return {
    sampleCount: count,
    maeBps: Math.round(sumAbs / count),
    biasBps: Math.round(sumSigned / count),
    within50BpsHitRatePct: Math.round((within50Count / count) * 1000) / 10,
    maxAbsDeviationBps: Math.round(maxAbs)
  }
}

// ============================================================================
// C08: QDII Subscription Quota & Purchase Limit Board
// ============================================================================

export type QdiiQuotaCategory = 'nasdaq100' | 'sp500' | 'tech' | 'global' | 'gold'
export type QdiiQuotaStatus = 'open' | 'limited' | 'suspended' | 'unknown'
/** Explicit fine-grained purchase cap state (R6-26: distinguishes `open_unlimited` from `open_cap_unknown`!). */
export type QdiiQuotaSubStatus =
  | 'open_unlimited'
  | 'open_cap_unknown'
  | 'limited_verified'
  | 'limited_cap_unknown'
  | 'suspended'
  | 'unknown'
export type QuotaDataQuality =
  | 'CONFIRMED'
  | 'REALTIME_ESTIMATE'
  | 'DELAYED'
  | 'CACHED'
  | 'PARTIAL'
  | 'UNAVAILABLE'

export interface QdiiQuotaItem {
  fundCode: string
  fundName: string
  fundNameZh: string
  fundNameEn: string
  fundCompanyZh?: string
  fundCompanyEn?: string
  category: QdiiQuotaCategory
  status: QdiiQuotaStatus
  /** Explicit cap-verification sub-status: NEVER maps `open_cap_unknown` to "不限额"! */
  quotaSubStatus?: QdiiQuotaSubStatus
  dailyLimitMinor: number | null
  /** True ONLY when a live source explicitly confirmed a numeric limit, unlimited status, or suspension. */
  limitVerified: boolean
  currency: 'CNY' | 'USD'
  ytdReturnBps: number | null
  oneYearReturnBps: number | null
  limitChangedNoticeKey: string | null
  limitChangeNoticeZh?: string | null
  limitChangeNoticeEn?: string | null
  updatedDate: string
  verifiedAt: string | null
  sourceQuality: QuotaDataQuality
  probeErrorReason?: string | null
  isLive: boolean
}

export interface QdiiQuotaVerificationCounters {
  statusVerifiedCount: number
  capVerifiedCount: number
  totalCount: number
}

export function summarizeQdiiQuotaVerification(
  items: readonly QdiiQuotaItem[]
): QdiiQuotaVerificationCounters {
  let statusVerifiedCount = 0
  let capVerifiedCount = 0
  for (const it of items) {
    if (it.isLive && it.status !== 'unknown' && it.sourceQuality !== 'UNAVAILABLE') {
      statusVerifiedCount += 1
    }
    if (it.isLive && it.limitVerified) {
      capVerifiedCount += 1
    }
  }
  return {
    statusVerifiedCount,
    capVerifiedCount,
    totalCount: items.length
  }
}

export const CURATED_QDII_QUOTA_CATALOG: readonly QdiiQuotaItem[] =
  EXPANDED_QDII_FUND_CATALOG.map((item) => ({
    fundCode: item.fundCode,
    fundName: item.fundNameZh,
    fundNameZh: item.fundNameZh,
    fundNameEn: item.fundNameEn,
    fundCompanyZh: item.fundCompanyZh,
    fundCompanyEn: item.fundCompanyEn,
    category: item.category,
    status: item.defaultStatus,
    quotaSubStatus: 'unknown',
    dailyLimitMinor: item.defaultDailyLimitMinor,
    limitVerified: false,
    currency: item.currency,
    ytdReturnBps: item.defaultYtdReturnBps,
    oneYearReturnBps: item.defaultOneYearReturnBps,
    limitChangedNoticeKey: item.limitChangedNoticeKey,
    limitChangeNoticeZh: item.limitChangeNoticeZh,
    limitChangeNoticeEn: item.limitChangeNoticeEn,
    updatedDate: '',
    verifiedAt: null,
    sourceQuality: 'UNAVAILABLE',
    probeErrorReason: null,
    isLive: false
  }))

export function parseQuotaFromEastMoneyHtml(
  html: string,
  fallback: QdiiQuotaItem,
  nowIso: string = new Date().toISOString()
): QdiiQuotaItem | null {
  if (!html || html.length < 40) return null
  const todayIso = nowIso.slice(0, 10)
  // Strip tags lightly for robust label-value matching across EastMoney `jjfl_{code}.html` table cells
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ')

  let status: QdiiQuotaStatus | null = null
  if (/暂停申购/.test(plain)) {
    status = 'suspended'
  } else if (/限制大额申购/.test(plain)) {
    status = 'limited'
  } else if (/开放申购/.test(plain)) {
    status = 'open'
  }
  if (!status) return null

  let dailyLimitMinor: number | null = status === 'suspended' ? 0 : null
  let limitVerified = status === 'suspended'

  // Match official EastMoney jjfl cap labels (`日累计申购限额`, `单日累计购买上限`, `单日累计申购上限`)
  const capLabelRe =
    /(?:单日累计申购上限|日累计申购限额|单日累计购买上限|单日申购限额)[^0-9元美万无不]{0,20}([\d,.]+)\s*(万元|万美[元金]|元|美[元金])?/
  const explicitUnlimited =
    /不限额|不限制大额|无申购限额|(?:单日累计申购上限|日累计申购限额|单日累计购买上限)[^\d\n]{0,12}(?:无限|不限|无上限)/.test(
      plain
    )
  const limitMatch = capLabelRe.exec(plain)
  if (limitMatch) {
    const rawNum = Number(limitMatch[1].replace(/,/g, ''))
    if (Number.isFinite(rawNum) && rawNum >= 0) {
      const unit = limitMatch[2] ?? (fallback.currency === 'USD' ? '美元' : '元')
      const multiplier = unit.startsWith('万') ? 10_000 : 1
      dailyLimitMinor = Math.round(rawNum * multiplier * 100)
      limitVerified = true
    }
  } else if (status === 'open' && explicitUnlimited) {
    dailyLimitMinor = null
    limitVerified = true
  } else if (status === 'limited') {
    // Limited status confirmed, but numeric daily limit could not be parsed -> NEVER fabricate a number!
    dailyLimitMinor = null
    limitVerified = false
  } else if (status === 'open') {
    // Open status confirmed, but daily cap not explicitly stated -> NEVER fabricate "Unlimited" (R6-26)!
    dailyLimitMinor = null
    limitVerified = false
  }

  const quotaSubStatus: QdiiQuotaSubStatus =
    status === 'suspended'
      ? 'suspended'
      : status === 'limited'
        ? limitVerified
          ? 'limited_verified'
          : 'limited_cap_unknown'
        : limitVerified
          ? 'open_unlimited'
          : 'open_cap_unknown'

  let limitChangedNoticeKey: string | null = fallback.limitChangedNoticeKey
  if (fallback.status !== 'unknown' && status !== fallback.status) {
    if (status === 'suspended') limitChangedNoticeKey = 'quotaSuspended'
    else if (status === 'open') limitChangedNoticeKey = 'quotaRestored'
    else limitChangedNoticeKey = 'quotaTightened'
  }

  return {
    ...fallback,
    status,
    quotaSubStatus,
    dailyLimitMinor,
    limitVerified,
    limitChangedNoticeKey,
    updatedDate: todayIso,
    verifiedAt: nowIso,
    sourceQuality: limitVerified ? 'CONFIRMED' : 'PARTIAL',
    probeErrorReason: limitVerified ? null : 'LIMIT_AMOUNT_UNSTATED',
    isLive: true
  }
}

/**
 * Fallback parser for EastMoney `F10DataApi.aspx?type=lsjz&code=...&page=1&per=1` table
 * extracting official purchase status when `jjfl_{code}.html` is rate-limited or omits status.
 * NEVER fabricates a daily cap (`limitVerified: false` except for `suspended`).
 */
export function parseQuotaStatusFromLsjzHtml(
  html: string,
  fallback: QdiiQuotaItem,
  nowIso: string = new Date().toISOString()
): QdiiQuotaItem | null {
  if (!html || html.length < 30) return null
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ')
  let status: QdiiQuotaStatus | null = null
  if (/暂停申购/.test(plain)) status = 'suspended'
  else if (/限制大额申购/.test(plain)) status = 'limited'
  else if (/开放申购/.test(plain)) status = 'open'
  if (!status) return null

  const isSuspended = status === 'suspended'
  return {
    ...fallback,
    status,
    quotaSubStatus: isSuspended
      ? 'suspended'
      : status === 'limited'
        ? 'limited_cap_unknown'
        : 'open_cap_unknown',
    dailyLimitMinor: isSuspended ? 0 : null,
    limitVerified: isSuspended,
    updatedDate: nowIso.slice(0, 10),
    verifiedAt: nowIso,
    sourceQuality: isSuspended ? 'CONFIRMED' : 'PARTIAL',
    probeErrorReason: isSuspended ? null : 'LSJZ_STATUS_ONLY_CAP_UNSTATED',
    isLive: true
  }
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchFundQuotaText(
  url: string,
  options: {
    intelClient?: QuoteSessionClient
    fetcher?: typeof fetch
    timeoutMs: number
    signal?: AbortSignal
  }
): Promise<{ status: number; body: string }> {
  if (options.intelClient) {
    const resp = await options.intelClient.fetch(url, {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        Referer: 'https://fundf10.eastmoney.com/'
      }
    })
    return { status: resp.status, body: resp.text() }
  }
  if (options.fetcher) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs)
    try {
      const resp = await options.fetcher(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          Referer: 'https://fundf10.eastmoney.com/'
        }
      })
      return { status: resp.status, body: resp.ok ? await resp.text() : '' }
    } finally {
      clearTimeout(timer)
    }
  }
  return { status: 0, body: '' }
}

/**
 * On-demand single-fund quota lookup (`jjfl_{code}.html` primary + `lsjz` status fallback)
 * for Fund Detail view (`#144` Addendum 2) with HTTP 514 backoff protection.
 */
export async function fetchSingleFundQuota(
  fundCode: string,
  options?: {
    intelSessionClient?: QuoteSessionClient
    fetcher?: typeof fetch
    timeoutMs?: number
    pacingMs?: number
    nowProvider?: () => Date
    signal?: AbortSignal
  }
): Promise<QdiiQuotaItem> {
  const cleanCode = fundCode.trim().toUpperCase()
  const baseItem: QdiiQuotaItem =
    CURATED_QDII_QUOTA_CATALOG.find((c) => c.fundCode === cleanCode) ?? {
      fundCode: cleanCode,
      fundName: cleanCode,
      fundNameZh: cleanCode,
      fundNameEn: cleanCode,
      category: 'global',
      status: 'unknown',
      quotaSubStatus: 'unknown',
      dailyLimitMinor: null,
      limitVerified: false,
      currency: 'CNY',
      ytdReturnBps: null,
      oneYearReturnBps: null,
      limitChangedNoticeKey: null,
      limitChangeNoticeZh: null,
      limitChangeNoticeEn: null,
      updatedDate: '',
      verifiedAt: null,
      sourceQuality: 'UNAVAILABLE',
      probeErrorReason: null,
      isLive: false
    }

  const intelClient = options?.intelSessionClient
  const fetcher = options?.fetcher
  const timeoutMs = options?.timeoutMs ?? 5_000
  const nowProvider = options?.nowProvider ?? (() => new Date())
  const retryDelayMs = options?.pacingMs !== undefined ? options.pacingMs : intelClient ? 350 : 0

  if (!intelClient && !fetcher) {
    return {
      ...baseItem,
      limitVerified: false,
      verifiedAt: null,
      sourceQuality: 'UNAVAILABLE',
      probeErrorReason: 'OFFLINE_OR_NO_INTEL_POLICY_CLIENT',
      isLive: false
    }
  }

  const jjflUrl = `https://fundf10.eastmoney.com/jjfl_${encodeURIComponent(cleanCode)}.html`
  let lastStatus = 0
  try {
    let res = await fetchFundQuotaText(jjflUrl, { intelClient, fetcher, timeoutMs, signal: options?.signal })
    lastStatus = res.status
    // Gentle retry once on EastMoney HTTP 514 (Frequency Capped) or 429
    if ((res.status === 514 || res.status === 429) && !options?.signal?.aborted) {
      await sleepMs(retryDelayMs > 0 ? retryDelayMs * 2 : 0)
      res = await fetchFundQuotaText(jjflUrl, { intelClient, fetcher, timeoutMs, signal: options?.signal })
      lastStatus = res.status
    }
    if (res.status >= 200 && res.status < 300) {
      const parsed = parseQuotaFromEastMoneyHtml(res.body, baseItem, nowProvider().toISOString())
      if (parsed) return parsed
    }
  } catch (err) {
    lastStatus = 0
    void err
  }

  // Fallback to `lsjz` on `fundf10.eastmoney.com` for purchase status when `jjfl` failed/omitted status
  try {
    const lsjzUrl = `https://fundf10.eastmoney.com/F10DataApi.aspx?type=lsjz&code=${encodeURIComponent(cleanCode)}&page=1&per=1`
    const lsjzRes = await fetchFundQuotaText(lsjzUrl, { intelClient, fetcher, timeoutMs, signal: options?.signal })
    if (lsjzRes.status >= 200 && lsjzRes.status < 300) {
      const parsedLsjz = parseQuotaStatusFromLsjzHtml(lsjzRes.body, baseItem, nowProvider().toISOString())
      if (parsedLsjz) return parsedLsjz
    }
  } catch {
    // Fall through to honest unavailable
  }

  return {
    ...baseItem,
    status: 'unknown',
    quotaSubStatus: 'unknown',
    dailyLimitMinor: null,
    limitVerified: false,
    verifiedAt: null,
    sourceQuality: 'UNAVAILABLE',
    probeErrorReason: lastStatus > 0 ? `HTTP_${lastStatus}` : 'PROBE_FAILED',
    isLive: false
  }
}

export async function fetchQdiiQuotaBoard(options?: {
  intelSessionClient?: QuoteSessionClient
  fetcher?: typeof fetch
  timeoutMs?: number
  priorityFundCodes?: readonly string[]
  /** Optional subset of fund codes for on-demand single/few-fund lookup (`#144` Addendum 2). */
  fundCodes?: readonly string[]
  /** Concurrency cap (default 2 to avoid EastMoney HTTP 514 Frequency Capped!). */
  concurrency?: number
  /** Gentle inter-request pacing in ms (defaults to 150ms for live intelClient, 0ms for mock fetcher). */
  pacingMs?: number
  nowProvider?: () => Date
  signal?: AbortSignal
}): Promise<QdiiQuotaItem[]> {
  const intelClient = options?.intelSessionClient
  const fetcher = options?.fetcher
  const timeoutMs = options?.timeoutMs ?? 5_000
  const nowProvider = options?.nowProvider ?? (() => new Date())

  const requestedCodes = options?.fundCodes
    ? Array.from(new Set(options.fundCodes.map((c) => c.trim().toUpperCase()).filter(Boolean)))
    : null

  const targetList: QdiiQuotaItem[] = requestedCodes
    ? requestedCodes.map(
        (code) =>
          CURATED_QDII_QUOTA_CATALOG.find((c) => c.fundCode === code) ?? {
            fundCode: code,
            fundName: code,
            fundNameZh: code,
            fundNameEn: code,
            category: 'global',
            status: 'unknown',
            quotaSubStatus: 'unknown',
            dailyLimitMinor: null,
            limitVerified: false,
            currency: 'CNY',
            ytdReturnBps: null,
            oneYearReturnBps: null,
            limitChangedNoticeKey: null,
            limitChangeNoticeZh: null,
            limitChangeNoticeEn: null,
            updatedDate: '',
            verifiedAt: null,
            sourceQuality: 'UNAVAILABLE',
            probeErrorReason: null,
            isLive: false
          }
      )
    : [...CURATED_QDII_QUOTA_CATALOG]

  // Never fall back to naked global `fetch`: require policy-enforced MarketIntelPolicy client
  // (or an explicitly injected test fetcher).
  if (!intelClient && !fetcher) {
    return targetList.map((item) => ({
      ...item,
      limitVerified: false,
      verifiedAt: null,
      sourceQuality: 'UNAVAILABLE',
      probeErrorReason: 'OFFLINE_OR_NO_INTEL_POLICY_CLIENT',
      isLive: false
    }))
  }

  const prioritySet = new Set(
    (options?.priorityFundCodes ?? []).map((code) => code.trim().toUpperCase()).filter(Boolean)
  )
  const orderedIndices = targetList.map((_, idx) => idx).sort((a, b) => {
    const aPri = prioritySet.has(targetList[a].fundCode) ? 0 : 1
    const bPri = prioritySet.has(targetList[b].fundCode) ? 0 : 1
    return aPri - bPri || a - b
  })

  const results: QdiiQuotaItem[] = new Array(targetList.length)
  let cursor = 0
  // Round 6: Throttle EastMoney `fundf10` strictly to concurrency 2 + gentle pacing to prevent HTTP 514!
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 2, orderedIndices.length))
  const pacingMs = options?.pacingMs !== undefined ? Math.max(0, options.pacingMs) : intelClient ? 150 : 0

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < orderedIndices.length) {
      const idx = cursor
      cursor += 1
      const targetIdx = orderedIndices[idx]
      const item = targetList[targetIdx]
      results[targetIdx] = await fetchSingleFundQuota(item.fundCode, {
        intelSessionClient: intelClient,
        fetcher,
        timeoutMs,
        pacingMs,
        nowProvider,
        signal: options?.signal
      })
      if (pacingMs > 0 && cursor < orderedIndices.length) {
        await sleepMs(pacingMs)
      }
    }
  })
  await Promise.all(workers)

  return results
}

export async function fetchQdiiQuotaBoardWithSummary(
  options?: Parameters<typeof fetchQdiiQuotaBoard>[0]
): Promise<QdiiQuotaVerificationCounters & { items: QdiiQuotaItem[] }> {
  const items = await fetchQdiiQuotaBoard(options)
  return {
    items,
    ...summarizeQdiiQuotaVerification(items)
  }
}

// ============================================================================
// C02 + C03 + C09: Fund Top-10 QoQ Diff, Multi-Fund Overlap Matrix & Discovery
// ============================================================================

export type HoldingChangeTag = 'new' | 'increased' | 'decreased' | 'unchanged' | 'exited'

export interface FundHoldingDisclosureItem {
  symbol: string
  name: string
  weightBps: number
  liveChangeBps?: number | null
  sector?: string
}

export interface FundHoldingDiffRow {
  symbol: string
  name: string
  currentWeightBps: number
  previousWeightBps: number
  deltaWeightBps: number
  changeTag: HoldingChangeTag
  liveChangeBps: number | null
}

export interface FundDisclosureProfile {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  disclosureDate: string
  themes?: readonly string[]
  holdings: readonly FundHoldingDisclosureItem[]
  previousHoldings?: readonly FundHoldingDisclosureItem[]
}

export interface FundOverlapSharedStock {
  symbol: string
  name: string
  weightABps: number
  weightBBps: number
  minWeightBps: number
}

export interface FundOverlapPair {
  fundCodeA: string
  fundNameA: string
  fundCodeB: string
  fundNameB: string
  overlapBps: number
  sharedStocks: FundOverlapSharedStock[]
  coverageNoticeBps: number
}

export interface FundOverlapMatrixResult {
  fundCodes: string[]
  matrixBps: Record<string, Record<string, number>>
  pairs: FundOverlapPair[]
  maxOverlapBps: number
}

export interface CuratedPublicFundEntry extends FundDisclosureProfile {
  category: string
  market: 'CN_OTC_FUND' | 'CN_ETF' | 'US'
  themes: readonly string[]
  oneYearReturnBps: number
}

export interface CompanyFundMatch {
  fund: CuratedPublicFundEntry
  matchedHolding: FundHoldingDisclosureItem
}

function normalizeSymbolKey(symbol: string): string {
  const cleaned = symbol.trim().toUpperCase()
  const dotIdx = cleaned.indexOf('.')
  return dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned
}

export function computeQuarterlyHoldingsDiff(
  current: readonly FundHoldingDisclosureItem[],
  previous: readonly FundHoldingDisclosureItem[]
): FundHoldingDiffRow[] {
  const prevMap = new Map<string, FundHoldingDisclosureItem>()
  for (const item of previous) {
    prevMap.set(normalizeSymbolKey(item.symbol), item)
  }

  const seen = new Set<string>()
  const activeRows: FundHoldingDiffRow[] = []
  const exitedRows: FundHoldingDiffRow[] = []

  for (const cur of current) {
    const key = normalizeSymbolKey(cur.symbol)
    seen.add(key)
    const prev = prevMap.get(key)
    const curW = Math.max(0, Math.round(cur.weightBps))
    const prevW = prev ? Math.max(0, Math.round(prev.weightBps)) : 0
    const delta = curW - prevW
    let changeTag: HoldingChangeTag
    if (!prev) changeTag = 'new'
    else if (delta > 0) changeTag = 'increased'
    else if (delta < 0) changeTag = 'decreased'
    else changeTag = 'unchanged'

    activeRows.push({
      symbol: cur.symbol,
      name: cur.name,
      currentWeightBps: curW,
      previousWeightBps: prevW,
      deltaWeightBps: delta,
      changeTag,
      liveChangeBps: cur.liveChangeBps ?? null
    })
  }

  for (const prev of previous) {
    const key = normalizeSymbolKey(prev.symbol)
    if (seen.has(key)) continue
    const prevW = Math.max(0, Math.round(prev.weightBps))
    exitedRows.push({
      symbol: prev.symbol,
      name: prev.name,
      currentWeightBps: 0,
      previousWeightBps: prevW,
      deltaWeightBps: -prevW,
      changeTag: 'exited',
      liveChangeBps: prev.liveChangeBps ?? null
    })
  }

  activeRows.sort((a, b) => b.currentWeightBps - a.currentWeightBps)
  exitedRows.sort((a, b) => b.previousWeightBps - a.previousWeightBps)
  return [...activeRows, ...exitedRows]
}

export function computeFundOverlapMatrix(
  funds: readonly FundDisclosureProfile[]
): FundOverlapMatrixResult {
  const fundCodes = funds.map((f) => f.fundCode)
  const matrixBps: Record<string, Record<string, number>> = {}
  const pairs: FundOverlapPair[] = []
  let maxOverlapBps = 0

  const holdingMaps = funds.map((fund) => {
    const map = new Map<string, FundHoldingDisclosureItem>()
    let totalCoverage = 0
    for (const h of fund.holdings) {
      const key = normalizeSymbolKey(h.symbol)
      const existing = map.get(key)
      const weight = Math.max(0, Math.round(h.weightBps))
      totalCoverage += weight
      if (existing) {
        map.set(key, { ...existing, weightBps: existing.weightBps + weight })
      } else {
        map.set(key, { ...h, weightBps: weight })
      }
    }
    return { fund, map, totalCoverage: Math.min(10_000, totalCoverage) }
  })

  for (let i = 0; i < holdingMaps.length; i += 1) {
    const rowCode = holdingMaps[i].fund.fundCode
    matrixBps[rowCode] = {}
    matrixBps[rowCode][rowCode] = 10_000
  }

  for (let i = 0; i < holdingMaps.length; i += 1) {
    for (let j = i + 1; j < holdingMaps.length; j += 1) {
      const a = holdingMaps[i]
      const b = holdingMaps[j]
      const sharedStocks: FundOverlapSharedStock[] = []
      let overlapBps = 0

      for (const [key, itemA] of a.map.entries()) {
        const itemB = b.map.get(key)
        if (!itemB) continue
        const minWeightBps = Math.min(itemA.weightBps, itemB.weightBps)
        if (minWeightBps <= 0) continue
        overlapBps += minWeightBps
        sharedStocks.push({
          symbol: itemA.symbol,
          name: itemA.name,
          weightABps: itemA.weightBps,
          weightBBps: itemB.weightBps,
          minWeightBps
        })
      }

      sharedStocks.sort((x, y) => y.minWeightBps - x.minWeightBps)
      const clampedOverlap = Math.min(10_000, Math.round(overlapBps))
      const coverageNoticeBps = Math.min(a.totalCoverage, b.totalCoverage)

      matrixBps[a.fund.fundCode][b.fund.fundCode] = clampedOverlap
      matrixBps[b.fund.fundCode][a.fund.fundCode] = clampedOverlap
      if (clampedOverlap > maxOverlapBps) maxOverlapBps = clampedOverlap

      pairs.push({
        fundCodeA: a.fund.fundCode,
        fundNameA: a.fund.fundName,
        fundCodeB: b.fund.fundCode,
        fundNameB: b.fund.fundName,
        overlapBps: clampedOverlap,
        sharedStocks,
        coverageNoticeBps
      })
    }
  }

  pairs.sort((a, b) => b.overlapBps - a.overlapBps)
  return { fundCodes, matrixBps, pairs, maxOverlapBps }
}

export const CURATED_PUBLIC_FUND_CATALOG: readonly CuratedPublicFundEntry[] = [
  {
    fundCode: '270042',
    fundName: '广发纳斯达克100ETF联接(QDII)A',
    fundNameZh: '广发纳斯达克100ETF联接(QDII)A',
    fundNameEn: 'GF Nasdaq-100 ETF Feeder (QDII) A',
    category: 'nasdaq100',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['nasdaq_us', 'ai_tech', 'us_mega_cap'],
    oneYearReturnBps: 2940,
    holdings: [
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 890, liveChangeBps: 85 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 840, liveChangeBps: 112 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 810, liveChangeBps: 240 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 560, liveChangeBps: 94 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 520, liveChangeBps: 165 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 490, liveChangeBps: 72 },
      { symbol: 'TSLA', name: 'Tesla Inc.', weightBps: 380, liveChangeBps: -110 },
      { symbol: 'GOOGL', name: 'Alphabet Inc. A', weightBps: 270, liveChangeBps: 48 },
      { symbol: 'COST', name: 'Costco Wholesale', weightBps: 250, liveChangeBps: 35 },
      { symbol: 'NFLX', name: 'Netflix Inc.', weightBps: 220, liveChangeBps: 120 }
    ]
  },
  {
    fundCode: '050025',
    fundName: '博时标普500ETF联接(QDII)A',
    fundNameZh: '博时标普500ETF联接(QDII)A',
    fundNameEn: 'Bosera S&P 500 ETF Feeder (QDII) A',
    category: 'sp500',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['sp500_core', 'us_mega_cap', 'global_balanced'],
    oneYearReturnBps: 2510,
    holdings: [
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 710, liveChangeBps: 85 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 660, liveChangeBps: 112 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 640, liveChangeBps: 240 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 380, liveChangeBps: 94 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 260, liveChangeBps: 72 },
      { symbol: 'GOOGL', name: 'Alphabet Inc. A', weightBps: 210, liveChangeBps: 48 },
      { symbol: 'BRK.B', name: 'Berkshire Hathaway B', weightBps: 180, liveChangeBps: 22 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 170, liveChangeBps: 165 },
      { symbol: 'LLY', name: 'Eli Lilly & Co.', weightBps: 155, liveChangeBps: -40 },
      { symbol: 'JPM', name: 'JPMorgan Chase & Co.', weightBps: 140, liveChangeBps: 60 }
    ]
  },
  {
    fundCode: '161128',
    fundName: '易方达标普信息科技指数(QDII-LOF)A',
    fundNameZh: '易方达标普信息科技指数(QDII-LOF)A',
    fundNameEn: 'E Fund S&P Info Tech Index (QDII-LOF) A',
    category: 'tech',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['ai_tech', 'semiconductor', 'us_mega_cap'],
    oneYearReturnBps: 3680,
    holdings: [
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 2100, liveChangeBps: 112 },
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 2050, liveChangeBps: 85 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 1980, liveChangeBps: 240 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 560, liveChangeBps: 165 },
      { symbol: 'ORCL', name: 'Oracle Corp.', weightBps: 340, liveChangeBps: 95 },
      { symbol: 'CRM', name: 'Salesforce Inc.', weightBps: 280, liveChangeBps: 44 },
      { symbol: 'AMD', name: 'Advanced Micro Devices', weightBps: 250, liveChangeBps: 185 },
      { symbol: 'ADBE', name: 'Adobe Inc.', weightBps: 230, liveChangeBps: -25 },
      { symbol: 'QCOM', name: 'Qualcomm Inc.', weightBps: 210, liveChangeBps: 68 },
      { symbol: 'TXN', name: 'Texas Instruments', weightBps: 190, liveChangeBps: 30 }
    ]
  },
  {
    fundCode: '016452',
    fundName: '南方全球精选配置科技(QDII)A',
    fundNameZh: '南方全球精选配置科技(QDII)A',
    fundNameEn: 'Southern Global Tech Select (QDII) A',
    category: 'tech',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['ai_tech', 'semiconductor', 'global_balanced'],
    oneYearReturnBps: 3180,
    holdings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 940, liveChangeBps: 240 },
      { symbol: 'TSM', name: 'Taiwan Semiconductor ADR', weightBps: 870, liveChangeBps: 175 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 790, liveChangeBps: 112 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 650, liveChangeBps: 165 },
      { symbol: 'ASML', name: 'ASML Holding NV', weightBps: 540, liveChangeBps: 90 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 510, liveChangeBps: 94 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 470, liveChangeBps: 72 },
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 420, liveChangeBps: 110 },
      { symbol: 'SAP', name: 'SAP SE', weightBps: 350, liveChangeBps: 45 },
      { symbol: 'ANET', name: 'Arista Networks', weightBps: 320, liveChangeBps: 155 }
    ]
  },
  {
    fundCode: '006327',
    fundName: '易方达中证海外中国互联网50ETF联接(QDII)A',
    fundNameZh: '易方达中证海外中国互联网50ETF联接(QDII)A',
    fundNameEn: 'E Fund China Internet 50 ETF Feeder (QDII) A',
    category: 'china_tech',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['china_tech', 'ai_tech'],
    oneYearReturnBps: 1940,
    holdings: [
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 2850, liveChangeBps: 110 },
      { symbol: '09988', name: 'Alibaba Group', weightBps: 2240, liveChangeBps: 145 },
      { symbol: '03690', name: 'Meituan', weightBps: 1180, liveChangeBps: 88 },
      { symbol: 'PDD', name: 'PDD Holdings ADR', weightBps: 940, liveChangeBps: -65 },
      { symbol: '01810', name: 'Xiaomi Corp.', weightBps: 690, liveChangeBps: 195 },
      { symbol: '09618', name: 'JD.com Inc.', weightBps: 460, liveChangeBps: 52 },
      { symbol: '09999', name: 'NetEase Inc.', weightBps: 410, liveChangeBps: 30 },
      { symbol: '09888', name: 'Baidu Inc.', weightBps: 320, liveChangeBps: -18 },
      { symbol: '01024', name: 'Kuaishou Technology', weightBps: 280, liveChangeBps: 74 },
      { symbol: '09961', name: 'Trip.com Group', weightBps: 250, liveChangeBps: 90 }
    ]
  },
  {
    fundCode: '513180',
    fundName: '华夏恒生科技指数ETF',
    fundNameZh: '华夏恒生科技指数ETF',
    fundNameEn: 'ChinaAMC Hang Seng Tech ETF',
    category: 'china_tech',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['china_tech', 'semiconductor'],
    oneYearReturnBps: 2150,
    holdings: [
      { symbol: '01810', name: 'Xiaomi Corp.', weightBps: 860, liveChangeBps: 195 },
      { symbol: '03690', name: 'Meituan', weightBps: 840, liveChangeBps: 88 },
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 820, liveChangeBps: 110 },
      { symbol: '09988', name: 'Alibaba Group', weightBps: 810, liveChangeBps: 145 },
      { symbol: '09618', name: 'JD.com Inc.', weightBps: 760, liveChangeBps: 52 },
      { symbol: '00981', name: 'SMIC', weightBps: 640, liveChangeBps: 230 },
      { symbol: '02015', name: 'Li Auto Inc.', weightBps: 520, liveChangeBps: -45 },
      { symbol: '09999', name: 'NetEase Inc.', weightBps: 490, liveChangeBps: 30 },
      { symbol: '01024', name: 'Kuaishou Technology', weightBps: 460, liveChangeBps: 74 },
      { symbol: '00992', name: 'Lenovo Group', weightBps: 410, liveChangeBps: 62 }
    ]
  },
  {
    fundCode: '510300',
    fundName: '华泰柏瑞沪深300ETF',
    fundNameZh: '华泰柏瑞沪深300ETF',
    fundNameEn: 'Huatai-PineBridge CSI 300 ETF',
    category: 'cn_broad',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['cn_broad', 'high_dividend', 'consumer'],
    oneYearReturnBps: 1320,
    holdings: [
      { symbol: '600519', name: 'Kweichow Moutai', weightBps: 490, liveChangeBps: 42 },
      { symbol: '300750', name: 'CATL', weightBps: 390, liveChangeBps: 168 },
      { symbol: '601318', name: 'Ping An Insurance', weightBps: 280, liveChangeBps: 55 },
      { symbol: '600036', name: 'China Merchants Bank', weightBps: 250, liveChangeBps: 34 },
      { symbol: '600900', name: 'China Yangtze Power', weightBps: 210, liveChangeBps: 18 },
      { symbol: '000333', name: 'Midea Group', weightBps: 195, liveChangeBps: 62 },
      { symbol: '601899', name: 'Zijin Mining', weightBps: 180, liveChangeBps: 140 },
      { symbol: '002594', name: 'BYD Co. Ltd.', weightBps: 175, liveChangeBps: 115 },
      { symbol: '000858', name: 'Wuliangye Yibin', weightBps: 155, liveChangeBps: 28 },
      { symbol: '601166', name: 'Industrial Bank', weightBps: 145, liveChangeBps: 20 }
    ]
  },
  {
    fundCode: '510880',
    fundName: '华泰柏瑞上证红利ETF',
    fundNameZh: '华泰柏瑞上证红利ETF',
    fundNameEn: 'Huatai-PineBridge SSE Dividend ETF',
    category: 'dividend',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['high_dividend', 'cn_broad'],
    oneYearReturnBps: 1460,
    holdings: [
      { symbol: '601919', name: 'COSCO Shipping Holdings', weightBps: 480, liveChangeBps: 75 },
      { symbol: '601088', name: 'China Shenhua Energy', weightBps: 410, liveChangeBps: 40 },
      { symbol: '601225', name: 'Shaanxi Coal Industry', weightBps: 360, liveChangeBps: 25 },
      { symbol: '600036', name: 'China Merchants Bank', weightBps: 330, liveChangeBps: 34 },
      { symbol: '601006', name: 'Daqin Railway', weightBps: 310, liveChangeBps: 15 },
      { symbol: '600900', name: 'China Yangtze Power', weightBps: 290, liveChangeBps: 18 },
      { symbol: '601398', name: 'ICBC', weightBps: 270, liveChangeBps: 22 },
      { symbol: '601939', name: 'China Construction Bank', weightBps: 260, liveChangeBps: 26 },
      { symbol: '600028', name: 'Sinopec', weightBps: 240, liveChangeBps: -10 },
      { symbol: '601857', name: 'PetroChina', weightBps: 230, liveChangeBps: 12 }
    ]
  },
  {
    fundCode: '512480',
    fundName: '国联安中证全指半导体ETF',
    fundNameZh: '国联安中证全指半导体ETF',
    fundNameEn: 'CPIC CSI Semiconductor ETF',
    category: 'semiconductor',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['semiconductor', 'ai_tech'],
    oneYearReturnBps: 2890,
    holdings: [
      { symbol: '688981', name: 'SMIC (STAR)', weightBps: 1020, liveChangeBps: 235 },
      { symbol: '688041', name: 'Hygon Information', weightBps: 960, liveChangeBps: 290 },
      { symbol: '688256', name: 'Cambricon Technologies', weightBps: 890, liveChangeBps: 340 },
      { symbol: '002371', name: 'NAURA Technology', weightBps: 830, liveChangeBps: 175 },
      { symbol: '603501', name: 'Will Semiconductor', weightBps: 620, liveChangeBps: 110 },
      { symbol: '688012', name: 'AMEC', weightBps: 580, liveChangeBps: 145 },
      { symbol: '688008', name: 'Montage Technology', weightBps: 510, liveChangeBps: 190 },
      { symbol: '603986', name: 'GigaDevice', weightBps: 440, liveChangeBps: 85 },
      { symbol: '600584', name: 'JCET Group', weightBps: 390, liveChangeBps: 70 },
      { symbol: '002049', name: 'Unigroup Guoxin', weightBps: 350, liveChangeBps: 50 }
    ]
  },
  {
    fundCode: '518880',
    fundName: '华安黄金易ETF',
    fundNameZh: '华安黄金易ETF',
    fundNameEn: 'HuaAn Gold ETF',
    category: 'gold',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['gold_commodity', 'global_balanced'],
    oneYearReturnBps: 3140,
    holdings: [
      { symbol: 'AU9999', name: 'SGE Physical Gold Spot Au99.99', weightBps: 9850, liveChangeBps: 95 },
      { symbol: 'AU9995', name: 'SGE Physical Gold Spot Au99.95', weightBps: 120, liveChangeBps: 92 }
    ]
  },
  {
    fundCode: '164701',
    fundName: '汇添富黄金及贵金属(QDII-LOF)A',
    fundNameZh: '汇添富黄金及贵金属(QDII-LOF)A',
    fundNameEn: 'China Universal Gold & Precious Metals (QDII-LOF) A',
    category: 'gold',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['gold_commodity'],
    oneYearReturnBps: 3190,
    holdings: [
      { symbol: 'GLD', name: 'SPDR Gold Shares', weightBps: 1920, liveChangeBps: 105 },
      { symbol: 'IAU', name: 'iShares Gold Trust', weightBps: 1840, liveChangeBps: 104 },
      { symbol: 'SGOL', name: 'abrdn Physical Gold Shares', weightBps: 1650, liveChangeBps: 102 },
      { symbol: 'GLDM', name: 'SPDR Gold MiniShares', weightBps: 1520, liveChangeBps: 105 },
      { symbol: 'NEM', name: 'Newmont Corp.', weightBps: 620, liveChangeBps: 140 },
      { symbol: 'GOLD', name: 'Barrick Gold Corp.', weightBps: 540, liveChangeBps: 118 }
    ]
  },
  {
    fundCode: '110011',
    fundName: '易方达优质精选混合',
    fundNameZh: '易方达优质精选混合',
    fundNameEn: 'E Fund Blue Chip Consumer Select',
    category: 'consumer',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['consumer', 'high_dividend'],
    oneYearReturnBps: 980,
    holdings: [
      { symbol: '600519', name: 'Kweichow Moutai', weightBps: 960, liveChangeBps: 42 },
      { symbol: '000858', name: 'Wuliangye Yibin', weightBps: 920, liveChangeBps: 28 },
      { symbol: '000568', name: 'Luzhou Laojiao', weightBps: 840, liveChangeBps: 18 },
      { symbol: '600809', name: 'Shanxi Fenjiu', weightBps: 780, liveChangeBps: 35 },
      { symbol: '000333', name: 'Midea Group', weightBps: 750, liveChangeBps: 62 },
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 710, liveChangeBps: 110 },
      { symbol: '600887', name: 'Yili Industrial', weightBps: 620, liveChangeBps: 15 },
      { symbol: '600690', name: 'Haier Smart Home', weightBps: 540, liveChangeBps: 48 },
      { symbol: '02319', name: 'Mengniu Dairy', weightBps: 430, liveChangeBps: -12 },
      { symbol: '02020', name: 'ANTA Sports', weightBps: 390, liveChangeBps: 66 }
    ]
  },
  {
    fundCode: '512010',
    fundName: '易方达沪深300医药卫生ETF',
    fundNameZh: '易方达沪深300医药卫生ETF',
    fundNameEn: 'E Fund CSI 300 Healthcare ETF',
    category: 'healthcare',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['healthcare'],
    oneYearReturnBps: 740,
    holdings: [
      { symbol: '600276', name: 'Jiangsu Hengrui Pharma', weightBps: 1420, liveChangeBps: 85 },
      { symbol: '300760', name: 'Mindray Bio-Medical', weightBps: 1280, liveChangeBps: 44 },
      { symbol: '603259', name: 'WuXi AppTec', weightBps: 1090, liveChangeBps: 120 },
      { symbol: '600436', name: 'Pien Tze Huang', weightBps: 840, liveChangeBps: 15 },
      { symbol: '300015', name: 'Aier Eye Hospital', weightBps: 760, liveChangeBps: -22 },
      { symbol: '000538', name: 'Yunnan Baiyao', weightBps: 680, liveChangeBps: 28 },
      { symbol: '688271', name: 'United Imaging Healthcare', weightBps: 610, liveChangeBps: 95 },
      { symbol: '002007', name: 'Hualan Biological', weightBps: 420, liveChangeBps: 10 }
    ]
  },
  {
    fundCode: 'QQQ',
    fundName: 'Invesco QQQ Trust',
    fundNameZh: 'Invesco QQQ Trust',
    fundNameEn: 'Invesco QQQ Trust',
    category: 'nasdaq100',
    market: 'US',
    disclosureDate: '2026-09-30',
    themes: ['nasdaq_us', 'ai_tech', 'us_mega_cap'],
    oneYearReturnBps: 3010,
    holdings: [
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 905, liveChangeBps: 85 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 855, liveChangeBps: 112 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 825, liveChangeBps: 240 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 575, liveChangeBps: 94 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 530, liveChangeBps: 165 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 495, liveChangeBps: 72 },
      { symbol: 'TSLA', name: 'Tesla Inc.', weightBps: 390, liveChangeBps: -110 },
      { symbol: 'GOOGL', name: 'Alphabet Inc. A', weightBps: 275, liveChangeBps: 48 },
      { symbol: 'COST', name: 'Costco Wholesale', weightBps: 255, liveChangeBps: 35 },
      { symbol: 'NFLX', name: 'Netflix Inc.', weightBps: 225, liveChangeBps: 120 }
    ]
  },
  {
    fundCode: 'VOO',
    fundName: 'Vanguard S&P 500 ETF',
    fundNameZh: 'Vanguard S&P 500 ETF',
    fundNameEn: 'Vanguard S&P 500 ETF',
    category: 'sp500',
    market: 'US',
    disclosureDate: '2026-09-30',
    themes: ['sp500_core', 'us_mega_cap', 'global_balanced'],
    oneYearReturnBps: 2590,
    holdings: [
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 715, liveChangeBps: 85 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 665, liveChangeBps: 112 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 645, liveChangeBps: 240 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 385, liveChangeBps: 94 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 265, liveChangeBps: 72 },
      { symbol: 'GOOGL', name: 'Alphabet Inc. A', weightBps: 215, liveChangeBps: 48 },
      { symbol: 'BRK.B', name: 'Berkshire Hathaway B', weightBps: 185, liveChangeBps: 22 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 175, liveChangeBps: 165 },
      { symbol: 'LLY', name: 'Eli Lilly & Co.', weightBps: 160, liveChangeBps: -40 },
      { symbol: 'JPM', name: 'JPMorgan Chase & Co.', weightBps: 145, liveChangeBps: 60 }
    ]
  },
  {
    fundCode: 'SMH',
    fundName: 'VanEck Semiconductor ETF',
    fundNameZh: 'VanEck Semiconductor ETF',
    fundNameEn: 'VanEck Semiconductor ETF',
    category: 'semiconductor',
    market: 'US',
    disclosureDate: '2026-09-30',
    themes: ['semiconductor', 'ai_tech'],
    oneYearReturnBps: 4120,
    holdings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 2040, liveChangeBps: 240 },
      { symbol: 'TSM', name: 'Taiwan Semiconductor ADR', weightBps: 1320, liveChangeBps: 175 },
      { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 840, liveChangeBps: 165 },
      { symbol: 'ASML', name: 'ASML Holding NV', weightBps: 620, liveChangeBps: 90 },
      { symbol: 'AMD', name: 'Advanced Micro Devices', weightBps: 560, liveChangeBps: 185 },
      { symbol: 'QCOM', name: 'Qualcomm Inc.', weightBps: 490, liveChangeBps: 68 },
      { symbol: 'TXN', name: 'Texas Instruments', weightBps: 480, liveChangeBps: 30 },
      { symbol: 'AMAT', name: 'Applied Materials', weightBps: 460, liveChangeBps: 110 },
      { symbol: 'MU', name: 'Micron Technology', weightBps: 430, liveChangeBps: 145 },
      { symbol: 'LRCX', name: 'Lam Research', weightBps: 410, liveChangeBps: 98 }
    ]
  },
  {
    fundCode: 'SCHD',
    fundName: 'Schwab US Dividend Equity ETF',
    fundNameZh: 'Schwab US Dividend Equity ETF',
    fundNameEn: 'Schwab US Dividend Equity ETF',
    category: 'dividend',
    market: 'US',
    disclosureDate: '2026-09-30',
    themes: ['high_dividend', 'sp500_core'],
    oneYearReturnBps: 1640,
    holdings: [
      { symbol: 'ABBV', name: 'AbbVie Inc.', weightBps: 440, liveChangeBps: 45 },
      { symbol: 'HD', name: 'Home Depot Inc.', weightBps: 425, liveChangeBps: 62 },
      { symbol: 'CSCO', name: 'Cisco Systems', weightBps: 415, liveChangeBps: 30 },
      { symbol: 'KO', name: 'Coca-Cola Co.', weightBps: 405, liveChangeBps: 18 },
      { symbol: 'PEP', name: 'PepsiCo Inc.', weightBps: 395, liveChangeBps: 12 },
      { symbol: 'TXN', name: 'Texas Instruments', weightBps: 390, liveChangeBps: 30 },
      { symbol: 'BLK', name: 'BlackRock Inc.', weightBps: 385, liveChangeBps: 88 },
      { symbol: 'LMT', name: 'Lockheed Martin', weightBps: 375, liveChangeBps: 40 },
      { symbol: 'CVX', name: 'Chevron Corp.', weightBps: 365, liveChangeBps: -15 },
      { symbol: 'VZ', name: 'Verizon Communications', weightBps: 350, liveChangeBps: 10 }
    ]
  },
  {
    fundCode: '513050',
    fundName: '易方达中证海外中国互联网50ETF',
    fundNameZh: '易方达中证海外中国互联网50ETF',
    fundNameEn: 'E Fund CSI Overseas China Internet 50 ETF',
    category: 'china_tech',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['china_tech'],
    oneYearReturnBps: 1980,
    holdings: [
      { symbol: '00700', name: 'Tencent Holdings', weightBps: 2910, liveChangeBps: 110 },
      { symbol: '09988', name: 'Alibaba Group', weightBps: 2290, liveChangeBps: 145 },
      { symbol: '03690', name: 'Meituan', weightBps: 1200, liveChangeBps: 88 },
      { symbol: 'PDD', name: 'PDD Holdings ADR', weightBps: 960, liveChangeBps: -65 },
      { symbol: '01810', name: 'Xiaomi Corp.', weightBps: 700, liveChangeBps: 195 },
      { symbol: '09618', name: 'JD.com Inc.', weightBps: 470, liveChangeBps: 52 },
      { symbol: '09999', name: 'NetEase Inc.', weightBps: 420, liveChangeBps: 30 }
    ]
  },
  {
    fundCode: '513520',
    fundName: '华夏野村日经225ETF(QDII)',
    fundNameZh: '华夏野村日经225ETF(QDII)',
    fundNameEn: 'ChinaAMC Nomura Nikkei 225 ETF (QDII)',
    category: 'global',
    market: 'CN_ETF',
    disclosureDate: '2026-09-30',
    themes: ['global_balanced', 'semiconductor'],
    oneYearReturnBps: 2180,
    holdings: [
      { symbol: '9983', name: 'Fast Retailing Co.', weightBps: 1080, liveChangeBps: 85 },
      { symbol: '8035', name: 'Tokyo Electron Ltd.', weightBps: 760, liveChangeBps: 155 },
      { symbol: '6857', name: 'Advantest Corp.', weightBps: 590, liveChangeBps: 210 },
      { symbol: '9984', name: 'SoftBank Group', weightBps: 480, liveChangeBps: 130 },
      { symbol: '6758', name: 'Sony Group Corp.', weightBps: 340, liveChangeBps: 65 },
      { symbol: '7203', name: 'Toyota Motor Corp.', weightBps: 310, liveChangeBps: 40 }
    ]
  },
  {
    fundCode: '019304',
    fundName: '摩根标普500指数(QDII)A',
    fundNameZh: '摩根标普500指数(QDII)A',
    fundNameEn: 'Morgan S&P 500 Index (QDII) A',
    category: 'sp500',
    market: 'CN_OTC_FUND',
    disclosureDate: '2026-09-30',
    themes: ['sp500_core', 'global_balanced'],
    oneYearReturnBps: 2430,
    holdings: [
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 705, liveChangeBps: 85 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 655, liveChangeBps: 112 },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 635, liveChangeBps: 240 },
      { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 375, liveChangeBps: 94 },
      { symbol: 'META', name: 'Meta Platforms Inc.', weightBps: 255, liveChangeBps: 72 },
      { symbol: 'GOOGL', name: 'Alphabet Inc. A', weightBps: 205, liveChangeBps: 48 },
      { symbol: 'LLY', name: 'Eli Lilly & Co.', weightBps: 155, liveChangeBps: -40 }
    ]
  }
]

export function findFundsByTheme(
  theme: string,
  catalog: readonly CuratedPublicFundEntry[] = CURATED_PUBLIC_FUND_CATALOG
): CuratedPublicFundEntry[] {
  const needle = theme.trim().toLowerCase()
  if (!needle || needle === 'all') {
    return [...catalog].sort((a, b) => b.oneYearReturnBps - a.oneYearReturnBps)
  }
  return catalog
    .filter(
      (fund) =>
        fund.themes.some((th) => th.toLowerCase().includes(needle)) ||
        fund.category.toLowerCase().includes(needle)
    )
    .sort((a, b) => b.oneYearReturnBps - a.oneYearReturnBps)
}

export function findFundsByCompany(
  query: string,
  catalog: readonly CuratedPublicFundEntry[] = CURATED_PUBLIC_FUND_CATALOG
): CompanyFundMatch[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []

  const matches: CompanyFundMatch[] = []
  for (const fund of catalog) {
    let best: FundHoldingDisclosureItem | null = null
    for (const holding of fund.holdings) {
      const sym = holding.symbol.toLowerCase()
      const name = holding.name.toLowerCase()
      if (sym.includes(needle) || name.includes(needle)) {
        if (!best || holding.weightBps > best.weightBps) {
          best = holding
        }
      }
    }
    if (best) {
      matches.push({ fund, matchedHolding: best })
    }
  }

  matches.sort((a, b) => b.matchedHolding.weightBps - a.matchedHolding.weightBps)
  return matches
}

// ============================================================================
// C04: Index Drawdown, Market Session Status & Heatmap Tile Builder
// ============================================================================

export type MarketRegionCode = 'CN' | 'HK' | 'US' | 'JP' | 'KR'
export type MarketSessionPhase =
  | 'pre_market'
  | 'open'
  | 'lunch_break'
  | 'after_hours'
  | 'closed'
  | 'weekend'

export interface MarketSessionStatus {
  region: MarketRegionCode
  phase: MarketSessionPhase
  localTimeLabel: string
  timezone: string
  isTradingOpen: boolean
  holidayNoteKey: string | null
}

export function computeDrawdownFromPeakBps(current: number, peak: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(peak) || peak <= 0) return 0
  if (current >= peak) return 0
  return Math.round(((current - peak) / peak) * 10_000)
}

interface LocalClockParts {
  weekday: number // 0=Sun..6=Sat
  hour: number
  minute: number
  label: string
}

function getLocalClockInOffset(now: Date, offsetMinutes: number): LocalClockParts {
  const shifted = new Date(now.getTime() + offsetMinutes * 60_000)
  const weekday = shifted.getUTCDay()
  const hour = shifted.getUTCHours()
  const minute = shifted.getUTCMinutes()
  const hh = String(hour).padStart(2, '0')
  const mm = String(minute).padStart(2, '0')
  return { weekday, hour, minute, label: `${hh}:${mm}` }
}

function isUsDstApprox(now: Date): boolean {
  const month = now.getUTCMonth() + 1 // 1..12
  return month >= 4 && month <= 10
}

export function getMarketSessionStatuses(now: Date = new Date()): MarketSessionStatus[] {
  const cnClock = getLocalClockInOffset(now, 8 * 60)
  const hkClock = cnClock
  const jpClock = getLocalClockInOffset(now, 9 * 60)
  const krClock = jpClock
  const usOffset = isUsDstApprox(now) ? -4 * 60 : -5 * 60
  const usClock = getLocalClockInOffset(now, usOffset)

  const evaluate = (
    region: MarketRegionCode,
    clock: LocalClockParts,
    timezone: string,
    classifier: (minutesOfDay: number) => MarketSessionPhase
  ): MarketSessionStatus => {
    if (clock.weekday === 0 || clock.weekday === 6) {
      return {
        region,
        phase: 'weekend',
        localTimeLabel: clock.label,
        timezone,
        isTradingOpen: false,
        holidayNoteKey: 'weekendClosed'
      }
    }
    const mins = clock.hour * 60 + clock.minute
    const phase = classifier(mins)
    return {
      region,
      phase,
      localTimeLabel: clock.label,
      timezone,
      isTradingOpen: phase === 'open',
      holidayNoteKey: null
    }
  }

  return [
    evaluate('CN', cnClock, 'Asia/Shanghai', (m) => {
      if (m >= 555 && m < 570) return 'pre_market' // 09:15-09:30
      if ((m >= 570 && m < 690) || (m >= 780 && m < 900)) return 'open' // 09:30-11:30, 13:00-15:00
      if (m >= 690 && m < 780) return 'lunch_break'
      return 'closed'
    }),
    evaluate('HK', hkClock, 'Asia/Hong_Kong', (m) => {
      if (m >= 540 && m < 570) return 'pre_market' // 09:00-09:30
      if ((m >= 570 && m < 720) || (m >= 780 && m < 960)) return 'open' // 09:30-12:00, 13:00-16:00
      if (m >= 720 && m < 780) return 'lunch_break'
      return 'closed'
    }),
    evaluate('US', usClock, 'America/New_York', (m) => {
      if (m >= 240 && m < 570) return 'pre_market' // 04:00-09:30
      if (m >= 570 && m < 960) return 'open' // 09:30-16:00
      if (m >= 960 && m < 1200) return 'after_hours' // 16:00-20:00
      return 'closed'
    }),
    evaluate('JP', jpClock, 'Asia/Tokyo', (m) => {
      if ((m >= 540 && m < 690) || (m >= 750 && m < 930)) return 'open' // 09:00-11:30, 12:30-15:30
      if (m >= 690 && m < 750) return 'lunch_break'
      return 'closed'
    }),
    evaluate('KR', krClock, 'Asia/Seoul', (m) => {
      if (m >= 510 && m < 540) return 'pre_market' // 08:30-09:00
      if (m >= 540 && m < 930) return 'open' // 09:00-15:30
      if (m >= 930 && m < 960) return 'after_hours'
      return 'closed'
    })
  ]
}

export type HeatmapScope = 'direct' | 'lookthrough' | 'market_sectors'

export interface HeatmapTileInput {
  symbol: string
  name: string
  scope: HeatmapScope
  marketValueMinor: number
  dailyChangeBps: number
  lastCloseChangeBps?: number
  cumulativeReturnBps: number
  viaFunds?: readonly string[]
}

export interface HeatmapTile extends HeatmapTileInput {
  lastCloseChangeBps: number
  weightBps: number
  intensityLevel: -3 | -2 | -1 | 0 | 1 | 2 | 3
}

function classifyIntensity(changeBps: number): -3 | -2 | -1 | 0 | 1 | 2 | 3 {
  if (changeBps >= 300) return 3
  if (changeBps >= 120) return 2
  if (changeBps > 0) return 1
  if (changeBps <= -300) return -3
  if (changeBps <= -120) return -2
  if (changeBps < 0) return -1
  return 0
}

export function buildHeatmapTiles(inputs: readonly HeatmapTileInput[]): HeatmapTile[] {
  const totalValue = inputs.reduce(
    (acc, item) => acc + Math.max(0, item.marketValueMinor),
    0
  )
  return inputs
    .map((item) => {
      const value = Math.max(0, item.marketValueMinor)
      const weightBps =
        totalValue > 0 ? Math.round((value / totalValue) * 10_000) : 0
      return {
        ...item,
        marketValueMinor: value,
        lastCloseChangeBps: item.lastCloseChangeBps ?? item.dailyChangeBps,
        weightBps,
        intensityLevel: classifyIntensity(item.dailyChangeBps)
      }
    })
    .sort((a, b) => b.marketValueMinor - a.marketValueMinor)
}

// ============================================================================
// DCA Historical Backtest Engine
// ============================================================================

export type DcaFrequency = 'weekly' | 'biweekly' | 'monthly'
export type DcaWindowYears = 1 | 2 | 3 | 5 | 10
export type DcaPresetId = 'nasdaq100' | 'sp500' | 'csi300' | 'gold' | 'hstech'

export interface DcaPricePoint {
  date: string
  price: number
}

export interface DcaBacktestInput {
  initialLumpSumMinor: number
  periodicAmountMinor: number
  frequency: DcaFrequency
  years: DcaWindowYears
  priceSeries?: readonly DcaPricePoint[]
  presetId?: string
}

export interface DcaCurvePoint {
  date: string
  investedMinor: number
  valueMinor: number
  drawdownBps: number
}

export interface DcaBacktestResult {
  presetId: string
  totalInvestedMinor: number
  endingValueMinor: number
  totalProfitMinor: number
  simpleReturnBps: number
  xirrAnnualizedBps: number
  maxDrawdownBps: number
  installmentCount: number
  curvePoints: DcaCurvePoint[]
  isHistoricalSample: boolean
}

interface PresetCurveParams {
  startPrice: number
  annualDrift: number
  cycleAmp1: number
  cyclePeriod1: number
  cycleAmp2: number
  cyclePeriod2: number
  shockCenterPct: number
  shockDepth: number
}

const DCA_PRESET_PARAMS: Record<DcaPresetId, PresetCurveParams> = {
  nasdaq100: {
    startPrice: 100,
    annualDrift: 0.165,
    cycleAmp1: 0.14,
    cyclePeriod1: 92,
    cycleAmp2: 0.06,
    cyclePeriod2: 29,
    shockCenterPct: 0.62,
    shockDepth: 0.24
  },
  sp500: {
    startPrice: 100,
    annualDrift: 0.118,
    cycleAmp1: 0.09,
    cyclePeriod1: 104,
    cycleAmp2: 0.04,
    cyclePeriod2: 33,
    shockCenterPct: 0.60,
    shockDepth: 0.18
  },
  csi300: {
    startPrice: 100,
    annualDrift: 0.048,
    cycleAmp1: 0.18,
    cyclePeriod1: 120,
    cycleAmp2: 0.07,
    cyclePeriod2: 37,
    shockCenterPct: 0.55,
    shockDepth: 0.22
  },
  gold: {
    startPrice: 100,
    annualDrift: 0.098,
    cycleAmp1: 0.07,
    cyclePeriod1: 110,
    cycleAmp2: 0.035,
    cyclePeriod2: 41,
    shockCenterPct: 0.45,
    shockDepth: 0.09
  },
  hstech: {
    startPrice: 100,
    annualDrift: 0.062,
    cycleAmp1: 0.24,
    cyclePeriod1: 88,
    cycleAmp2: 0.09,
    cyclePeriod2: 27,
    shockCenterPct: 0.52,
    shockDepth: 0.30
  }
}

export function generateRepresentativeDcaSeries(
  presetId: string,
  years: DcaWindowYears,
  endDateIso: string = '2026-12-16'
): DcaPricePoint[] {
  const key = (
    presetId in DCA_PRESET_PARAMS ? presetId : 'nasdaq100'
  ) as DcaPresetId
  const cfg = DCA_PRESET_PARAMS[key]
  const totalWeeks = years * 52
  const endMs = Date.parse(`${endDateIso}T00:00:00Z`)
  const safeEndMs = Number.isFinite(endMs) ? endMs : Date.parse('2026-12-16T00:00:00Z')
  const weekMs = 7 * 24 * 60 * 60 * 1000
  const startMs = safeEndMs - totalWeeks * weekMs

  const points: DcaPricePoint[] = []
  for (let i = 0; i <= totalWeeks; i += 1) {
    const progress = totalWeeks > 0 ? i / totalWeeks : 1
    const elapsedYears = i / 52
    const trend = Math.pow(1 + cfg.annualDrift, elapsedYears)
    const wave =
      1 +
      cfg.cycleAmp1 * Math.sin((2 * Math.PI * i) / cfg.cyclePeriod1) +
      cfg.cycleAmp2 * Math.cos((2 * Math.PI * i) / cfg.cyclePeriod2)
    const shockDist = (progress - cfg.shockCenterPct) / 0.11
    const shock = 1 - cfg.shockDepth * Math.exp(-0.5 * shockDist * shockDist)
    const price = Math.max(5, Math.round(cfg.startPrice * trend * wave * shock * 100) / 100)
    const dt = new Date(startMs + i * weekMs).toISOString().slice(0, 10)
    points.push({ date: dt, price })
  }
  return points
}

function daysBetweenIso(startIso: string, endIso: string): number {
  const a = Date.parse(`${startIso}T00:00:00Z`)
  const b = Date.parse(`${endIso}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return (b - a) / (24 * 60 * 60 * 1000)
}

function solveXirrBps(
  cashFlows: ReadonlyArray<{ date: string; amount: number }>
): number {
  if (cashFlows.length < 2) return 0
  const hasNeg = cashFlows.some((c) => c.amount < 0)
  const hasPos = cashFlows.some((c) => c.amount > 0)
  if (!hasNeg || !hasPos) return 0

  const baseDate = cashFlows[0].date
  const flows = cashFlows.map((c) => ({
    amount: c.amount,
    years: daysBetweenIso(baseDate, c.date) / 365
  }))

  const maxYears = flows[flows.length - 1].years
  if (maxYears <= 0) return 0

  const npv = (rate: number): number => {
    let sum = 0
    for (const cf of flows) {
      sum += cf.amount / Math.pow(1 + rate, cf.years)
    }
    return sum
  }

  const dNpv = (rate: number): number => {
    let sum = 0
    for (const cf of flows) {
      if (cf.years === 0) continue
      sum += (-cf.years * cf.amount) / Math.pow(1 + rate, cf.years + 1)
    }
    return sum
  }

  // Newton-Raphson first
  let rate = 0.08
  for (let iter = 0; iter < 40; iter += 1) {
    const val = npv(rate)
    if (Math.abs(val) < 1e-6) {
      return Math.max(-9900, Math.min(100_000, Math.round(rate * 10_000)))
    }
    const deriv = dNpv(rate)
    if (!Number.isFinite(deriv) || Math.abs(deriv) < 1e-10) break
    const next = rate - val / deriv
    if (!Number.isFinite(next) || next <= -0.99 || next > 20) break
    rate = next
  }

  // Bisection fallback
  let low = -0.95
  let high = 5.0
  let fLow = npv(low)
  let fHigh = npv(high)
  if (fLow * fHigh > 0) {
    return 0
  }
  for (let iter = 0; iter < 60; iter += 1) {
    const mid = (low + high) / 2
    const fMid = npv(mid)
    if (Math.abs(fMid) < 1e-5) {
      return Math.max(-9900, Math.min(100_000, Math.round(mid * 10_000)))
    }
    if (fLow * fMid <= 0) {
      high = mid
      fHigh = fMid
    } else {
      low = mid
      fLow = fMid
    }
  }
  return Math.max(-9900, Math.min(100_000, Math.round(((low + high) / 2) * 10_000)))
}

function shouldContributeOnPoint(
  index: number,
  pointDate: string,
  lastContribDate: string | null,
  frequency: DcaFrequency,
  isCustomSeries: boolean
): boolean {
  if (index === 0) return true
  if (isCustomSeries && !lastContribDate) return true
  if (!lastContribDate) return true
  const deltaDays = daysBetweenIso(lastContribDate, pointDate)
  if (frequency === 'weekly') return deltaDays >= 6
  if (frequency === 'biweekly') return deltaDays >= 13
  return pointDate.slice(0, 7) !== lastContribDate.slice(0, 7) || deltaDays >= 28
}

export function runDcaBacktest(input: DcaBacktestInput): DcaBacktestResult {
  const presetId = input.presetId ?? 'nasdaq100'
  const isCustomSeries = Array.isArray(input.priceSeries) && input.priceSeries.length > 0
  const rawSeries = isCustomSeries
    ? input.priceSeries!
    : generateRepresentativeDcaSeries(presetId, input.years)

  const validSeries = rawSeries.filter(
    (p) => Number.isFinite(p.price) && p.price > 0 && Boolean(p.date)
  )

  if (validSeries.length === 0) {
    return {
      presetId,
      totalInvestedMinor: 0,
      endingValueMinor: 0,
      totalProfitMinor: 0,
      simpleReturnBps: 0,
      xirrAnnualizedBps: 0,
      maxDrawdownBps: 0,
      installmentCount: 0,
      curvePoints: [],
      isHistoricalSample: !isCustomSeries
    }
  }

  const initialMinor = Math.max(0, Math.round(input.initialLumpSumMinor))
  const periodicMinor = Math.max(0, Math.round(input.periodicAmountMinor))

  let sharesInMinorUnits = 0
  let totalInvestedMinor = 0
  let installmentCount = 0
  let lastContribDate: string | null = null
  let peakMultiple = 0
  let maxDrawdownBps = 0
  const cashFlows: Array<{ date: string; amount: number }> = []
  const curvePoints: DcaCurvePoint[] = []

  for (let i = 0; i < validSeries.length; i += 1) {
    const pt = validSeries[i]
    let contrib = 0
    if (i === 0 && initialMinor > 0) {
      contrib += initialMinor
    }
    if (
      periodicMinor > 0 &&
      shouldContributeOnPoint(
        i,
        pt.date,
        lastContribDate,
        input.frequency,
        isCustomSeries
      )
    ) {
      contrib += periodicMinor
      installmentCount += 1
      lastContribDate = pt.date
    }

    if (contrib > 0) {
      sharesInMinorUnits += contrib / pt.price
      totalInvestedMinor += contrib
      cashFlows.push({ date: pt.date, amount: -contrib })
    }

    const valueMinor = Math.round(sharesInMinorUnits * pt.price)
    const multiple = totalInvestedMinor > 0 ? valueMinor / totalInvestedMinor : 1
    if (multiple > peakMultiple) peakMultiple = multiple
    const ddBps =
      peakMultiple > 0 && multiple < peakMultiple
        ? Math.round(((multiple - peakMultiple) / peakMultiple) * 10_000)
        : 0
    if (ddBps < maxDrawdownBps) maxDrawdownBps = ddBps

    curvePoints.push({
      date: pt.date,
      investedMinor: totalInvestedMinor,
      valueMinor,
      drawdownBps: ddBps
    })
  }

  const lastPoint = validSeries[validSeries.length - 1]
  const endingValueMinor = Math.round(sharesInMinorUnits * lastPoint.price)
  const totalProfitMinor = endingValueMinor - totalInvestedMinor
  const simpleReturnBps =
    totalInvestedMinor > 0
      ? Math.round((totalProfitMinor / totalInvestedMinor) * 10_000)
      : 0

  if (endingValueMinor > 0) {
    cashFlows.push({ date: lastPoint.date, amount: endingValueMinor })
  }

  const xirrAnnualizedBps = solveXirrBps(cashFlows)

  return {
    presetId,
    totalInvestedMinor,
    endingValueMinor,
    totalProfitMinor,
    simpleReturnBps,
    xirrAnnualizedBps,
    maxDrawdownBps,
    installmentCount,
    curvePoints,
    isHistoricalSample: !isCustomSeries
  }
}

// ============================================================================
// C11: RFC 5545 .ics Calendar Exporter & "Related to Me" Portfolio Matcher
// ============================================================================

export type MarketCalendarEventKind =
  | 'earnings'
  | 'dividend'
  | 'ex_dividend'
  | 'macro'
  | 'holiday'
  | 'ipo'
  | 'fund_report'

export interface MarketCalendarEvent {
  id: string
  title: string
  date: string // YYYY-MM-DD
  startTimeUtc?: string // HH:mm
  endTimeUtc?: string // HH:mm
  kind: MarketCalendarEventKind
  market?: string
  symbol?: string
  description?: string
}

export interface MatchedFundReference {
  fundCode: string
  fundName: string
  weightBps: number
}

export interface MatchedCalendarEvent {
  event: MarketCalendarEvent
  isRelated: boolean
  isDirectMatch: boolean
  matchedViaFunds: MatchedFundReference[]
}

export function matchCalendarEventsToPortfolio(
  events: readonly MarketCalendarEvent[],
  directSymbols: readonly string[],
  fundDisclosures: readonly FundDisclosureProfile[]
): MatchedCalendarEvent[] {
  const directSet = new Set(directSymbols.map((s) => normalizeSymbolKey(s)))

  const stockToFunds = new Map<string, MatchedFundReference[]>()
  for (const fund of fundDisclosures) {
    for (const h of fund.holdings) {
      const key = normalizeSymbolKey(h.symbol)
      const list = stockToFunds.get(key) ?? []
      list.push({
        fundCode: fund.fundCode,
        fundName: fund.fundName,
        weightBps: h.weightBps
      })
      stockToFunds.set(key, list)
    }
  }

  return events.map((event) => {
    if (!event.symbol) {
      return {
        event,
        isRelated: false,
        isDirectMatch: false,
        matchedViaFunds: []
      }
    }
    const key = normalizeSymbolKey(event.symbol)
    const isDirectMatch = directSet.has(key)
    const viaFunds = [...(stockToFunds.get(key) ?? [])].sort(
      (a, b) => b.weightBps - a.weightBps
    )
    return {
      event,
      isRelated: isDirectMatch || viaFunds.length > 0,
      isDirectMatch,
      matchedViaFunds: viaFunds
    }
  })
}

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\\n')
    .replace(/\r/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function foldIcsLine(line: string): string {
  if (line.length <= 75) return line
  const parts: string[] = []
  let idx = 0
  while (idx < line.length) {
    const chunkLen = idx === 0 ? 75 : 74
    parts.push((idx === 0 ? '' : ' ') + line.slice(idx, idx + chunkLen))
    idx += chunkLen
  }
  return parts.join('\r\n')
}

function formatCompactDate(isoDate: string): string {
  const digits = isoDate.replace(/[^0-9]/g, '')
  return digits.length >= 8 ? digits.slice(0, 8) : '20260101'
}

function addOneDayCompact(isoDate: string): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`)
  if (!Number.isFinite(ms)) return formatCompactDate(isoDate)
  const next = new Date(ms + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  return formatCompactDate(next)
}

function formatCompactTime(hhmm: string): string {
  const digits = hhmm.replace(/[^0-9]/g, '')
  if (digits.length >= 6) return digits.slice(0, 6)
  if (digits.length === 4) return `${digits}00`
  return '000000'
}

export function exportCalendarEventsToIcs(
  events: readonly MarketCalendarEvent[],
  options?: { prodId?: string; dtStampUtc?: string }
): string {
  const prodId = options?.prodId ?? '-//Gildstep//Market Calendar//EN'
  const dtStamp =
    options?.dtStampUtc ??
    new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d+Z$/, 'Z')

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH'
  ]

  for (const ev of events) {
    const uidBase = ev.id.replace(/[^A-Za-z0-9._-]/g, '_') || 'event'
    const compactDate = formatCompactDate(ev.date)
    lines.push('BEGIN:VEVENT')
    lines.push(foldIcsLine(`UID:${uidBase}@gildstep.local`))
    lines.push(`DTSTAMP:${dtStamp}`)

    if (ev.startTimeUtc) {
      const startT = formatCompactTime(ev.startTimeUtc)
      const endT = formatCompactTime(ev.endTimeUtc ?? ev.startTimeUtc)
      lines.push(`DTSTART:${compactDate}T${startT}Z`)
      lines.push(`DTEND:${compactDate}T${endT}Z`)
    } else {
      lines.push(`DTSTART;VALUE=DATE:${compactDate}`)
      lines.push(`DTEND;VALUE=DATE:${addOneDayCompact(ev.date)}`)
    }

    const summaryPrefix = ev.symbol ? `[${ev.symbol}] ` : ''
    lines.push(foldIcsLine(`SUMMARY:${escapeIcsText(summaryPrefix + ev.title)}`))
    if (ev.description) {
      lines.push(foldIcsLine(`DESCRIPTION:${escapeIcsText(ev.description)}`))
    }
    lines.push(foldIcsLine(`CATEGORIES:${escapeIcsText(ev.kind.toUpperCase())}`))
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}
