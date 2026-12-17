// Pro Alerts (QDII Quota Change Detector + 52W/Peak Drawdown Hysteresis) &
// Morning Portfolio Daily Brief Generator (Round 5 Batches 3-5 Foundation).
//
// HARD TRUTHFULNESS & PRIVACY INVARIANTS:
// 1. QDII Quota Change Detector strictly IGNORES network/parse errors (`UNAVAILABLE` / `unknown`
//    status) so upstream outages NEVER trigger fake "quota reopened" alerts!
// 2. 52W / Peak Drawdown Evaluator delegates strictly to `evaluateMarketAlertHysteresis` (and
//    optionally `MarketAlertsRepository`) using real 52W/all-time peak prices — zero flapping!
// 3. Morning Portfolio Daily Brief respects Privacy Mode: when `privacyMode: true`, notification
//    summaries NEVER leak any absolute currency balance or monetary amount!

import {
  combineDataQuality,
  createCredibilityMetadata,
  createUnavailableCredibility,
  type DataQualityLevel
} from '../../../shared/engine/dataCredibility'
import type {
  AlertHysteresisRuleRecord,
  DailyBriefRecord,
  IndependentQdiiQuotaRow
} from '../../../shared/schemas/round5Contracts'
import {
  evaluateMarketAlertHysteresis,
  type AlertEvaluationOutcome,
  type MarketAlertsRepository
} from '../../db/repositories/marketAlertsRepo'
import type { PortfolioRiskRepository } from '../../db/repositories/portfolioRiskRepo'

// ============================================================================
// 1. QDII Quota Change Detector (Outage-Immune)
// ============================================================================

export type QdiiQuotaChangeKind =
  | 'quota_reopened'
  | 'quota_suspended'
  | 'quota_unlocked_unlimited'
  | 'quota_relaxed'
  | 'quota_tightened'

export interface QdiiQuotaChangeAlert {
  id: string
  fundCode: string
  fundNameZh: string
  fundNameEn: string
  currency: 'CNY' | 'USD'
  changeKind: QdiiQuotaChangeKind
  previousStatus: IndependentQdiiQuotaRow['statusField']['value']
  currentStatus: IndependentQdiiQuotaRow['statusField']['value']
  previousLimitMinor: number | null
  currentLimitMinor: number | null
  titleZh: string
  titleEn: string
  bodyZh: string
  bodyEn: string
  detectedAt: string
}

function isVerifiedQuotaStatus(row: IndependentQdiiQuotaRow): boolean {
  if (row.credibility.dataQuality === 'UNAVAILABLE') return false
  if (row.statusField.quality === 'UNAVAILABLE') return false
  const val = row.statusField.value
  return (
    val === 'open_unlimited_verified' ||
    val === 'open_limit_unverified' ||
    val === 'limited' ||
    val === 'suspended'
  )
}

function formatLimitLabel(limitMinor: number | null, currency: 'CNY' | 'USD', locale: 'zh-CN' | 'en'): string {
  if (limitMinor === null) return locale === 'zh-CN' ? '未公布限额' : 'unverified limit'
  const major = (limitMinor / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })
  return locale === 'zh-CN'
    ? `${major} ${currency === 'USD' ? '美元' : '元'}`
    : `${major} ${currency}`
}

/**
 * Compares previous vs current verified QDII quota rows and emits verified change alerts.
 * Strictly ignores any row whose status is `UNAVAILABLE` or `unknown` on EITHER side so network
 * failures or HTML parse errors NEVER produce fake "quota reopened" alerts.
 */
export function detectQdiiQuotaChanges(
  previousRows: readonly IndependentQdiiQuotaRow[],
  currentRows: readonly IndependentQdiiQuotaRow[],
  detectedAt: string = new Date().toISOString()
): QdiiQuotaChangeAlert[] {
  const prevByCode = new Map<string, IndependentQdiiQuotaRow>()
  for (const r of previousRows) {
    prevByCode.set(r.fundCode.trim().toUpperCase(), r)
  }

  const alerts: QdiiQuotaChangeAlert[] = []

  for (const curr of currentRows) {
    const code = curr.fundCode.trim().toUpperCase()
    const prev = prevByCode.get(code)
    if (!prev) continue

    // Hard outage-immunity gate: both snapshots MUST have verified non-unknown status!
    if (!isVerifiedQuotaStatus(prev) || !isVerifiedQuotaStatus(curr)) continue

    const pStatus = prev.statusField.value!
    const cStatus = curr.statusField.value!
    const pLimit =
      prev.dailyLimitMinorField.quality !== 'UNAVAILABLE' ? prev.dailyLimitMinorField.value : null
    const cLimit =
      curr.dailyLimitMinorField.quality !== 'UNAVAILABLE' ? curr.dailyLimitMinorField.value : null

    let changeKind: QdiiQuotaChangeKind | null = null
    let titleZh = ''
    let titleEn = ''
    let bodyZh = ''
    let bodyEn = ''

    if (pStatus === 'suspended' && (cStatus === 'limited' || cStatus === 'open_unlimited_verified' || cStatus === 'open_limit_unverified')) {
      changeKind = 'quota_reopened'
      titleZh = `${curr.fundNameZh} (${curr.fundCode}) 恢复申购`
      titleEn = `${curr.fundNameEn} (${curr.fundCode}) Subscriptions Reopened`
      bodyZh =
        cStatus === 'limited' && cLimit !== null
          ? `由暂停申购恢复为单日限购 ${formatLimitLabel(cLimit, curr.currency, 'zh-CN')}`
          : cStatus === 'open_unlimited_verified'
            ? '已核实由暂停申购恢复为开放申购（不限额）'
            : '由暂停申购恢复为开放申购（单日限额待核实）'
      bodyEn =
        cStatus === 'limited' && cLimit !== null
          ? `Reopened from suspended to daily cap ${formatLimitLabel(cLimit, curr.currency, 'en')}`
          : cStatus === 'open_unlimited_verified'
            ? 'Verified reopened from suspended to unlimited purchases'
            : 'Reopened from suspended (daily limit unverified)'
    } else if (pStatus !== 'suspended' && cStatus === 'suspended') {
      changeKind = 'quota_suspended'
      titleZh = `${curr.fundNameZh} (${curr.fundCode}) 暂停申购`
      titleEn = `${curr.fundNameEn} (${curr.fundCode}) Subscriptions Suspended`
      bodyZh = '场外申购已切换为暂停状态，请注意定投安排'
      bodyEn = 'OTC subscriptions are now suspended; review active SIP plans'
    } else if (pStatus === 'limited' && cStatus === 'open_unlimited_verified') {
      changeKind = 'quota_unlocked_unlimited'
      titleZh = `${curr.fundNameZh} (${curr.fundCode}) 取消大额限购`
      titleEn = `${curr.fundNameEn} (${curr.fundCode}) Daily Cap Lifted`
      bodyZh = `由单日限购 ${formatLimitLabel(pLimit, curr.currency, 'zh-CN')} 调整为已核实开放不限购`
      bodyEn = `Upgraded from ${formatLimitLabel(pLimit, curr.currency, 'en')} cap to verified unlimited`
    } else if (pStatus === 'open_unlimited_verified' && cStatus === 'limited') {
      changeKind = 'quota_tightened'
      titleZh = `${curr.fundNameZh} (${curr.fundCode}) 开启单日限购`
      titleEn = `${curr.fundNameEn} (${curr.fundCode}) Daily Cap Imposed`
      bodyZh = `单日申购限额已收紧至 ${formatLimitLabel(cLimit, curr.currency, 'zh-CN')}`
      bodyEn = `Daily purchase cap tightened to ${formatLimitLabel(cLimit, curr.currency, 'en')}`
    } else if (
      pStatus === 'limited' &&
      cStatus === 'limited' &&
      prev.dailyLimitMinorField.quality === 'CONFIRMED' &&
      curr.dailyLimitMinorField.quality === 'CONFIRMED' &&
      pLimit !== null &&
      cLimit !== null &&
      pLimit !== cLimit
    ) {
      if (cLimit > pLimit) {
        changeKind = 'quota_relaxed'
        titleZh = `${curr.fundNameZh} (${curr.fundCode}) 限额放宽`
        titleEn = `${curr.fundNameEn} (${curr.fundCode}) Daily Cap Relaxed`
        bodyZh = `单日限额由 ${formatLimitLabel(pLimit, curr.currency, 'zh-CN')} 放宽至 ${formatLimitLabel(cLimit, curr.currency, 'zh-CN')}`
        bodyEn = `Daily cap relaxed from ${formatLimitLabel(pLimit, curr.currency, 'en')} to ${formatLimitLabel(cLimit, curr.currency, 'en')}`
      } else {
        changeKind = 'quota_tightened'
        titleZh = `${curr.fundNameZh} (${curr.fundCode}) 限额收紧`
        titleEn = `${curr.fundNameEn} (${curr.fundCode}) Daily Cap Tightened`
        bodyZh = `单日限额由 ${formatLimitLabel(pLimit, curr.currency, 'zh-CN')} 收紧至 ${formatLimitLabel(cLimit, curr.currency, 'zh-CN')}`
        bodyEn = `Daily cap tightened from ${formatLimitLabel(pLimit, curr.currency, 'en')} to ${formatLimitLabel(cLimit, curr.currency, 'en')}`
      }
    }

    if (!changeKind) continue
    alerts.push({
      id: `qalert-${curr.fundCode}-${changeKind}-${detectedAt.slice(0, 10)}`,
      fundCode: curr.fundCode,
      fundNameZh: curr.fundNameZh,
      fundNameEn: curr.fundNameEn,
      currency: curr.currency,
      changeKind,
      previousStatus: pStatus,
      currentStatus: cStatus,
      previousLimitMinor: pLimit,
      currentLimitMinor: cLimit,
      titleZh,
      titleEn,
      bodyZh,
      bodyEn,
      detectedAt
    })
  }

  return alerts
}

// ============================================================================
// 2. 52W / Peak Drawdown Hysteresis Evaluator
// ============================================================================

export interface MarketPeakQuoteObservation {
  symbol: string
  currentPrice: number | null
  peak52wOrAllTimePrice: number | null
  peakKind: '52w' | 'all_time'
  dataQuality: DataQualityLevel
}

export interface DrawdownAlertEvaluationResult {
  ruleId: string
  symbol: string
  peakKind: '52w' | 'all_time'
  /** Observed drawdown in bps (<= 0, e.g. -1250 = -12.50%), or null when input unavailable. */
  observedDrawdownBps: number | null
  evaluation: AlertEvaluationOutcome | null
  unavailableReason: string | null
}

/**
 * Computes exact peak drawdown in basis points (<= 0). Returns null when prices are invalid/unavailable.
 */
export function computeDrawdownFromPeakBps(
  currentPrice: number | null | undefined,
  peakPrice: number | null | undefined
): number | null {
  if (
    typeof currentPrice !== 'number' ||
    typeof peakPrice !== 'number' ||
    !Number.isFinite(currentPrice) ||
    !Number.isFinite(peakPrice) ||
    currentPrice <= 0 ||
    peakPrice <= 0
  ) {
    return null
  }
  if (currentPrice >= peakPrice) return 0
  return Math.round(((currentPrice - peakPrice) / peakPrice) * 10_000)
}

/**
 * Evaluates 52W / all-time peak drawdown alert rules for indices (`^NDX`, `^GSPC`, `^DJI`) & watchlist
 * using `evaluateMarketAlertHysteresis` (and persisting state when `alertsRepo` is supplied).
 */
export function evaluateIndexAndWatchlistDrawdownAlerts(
  rules: readonly AlertHysteresisRuleRecord[],
  observations: readonly MarketPeakQuoteObservation[],
  options: {
    nowIso: string
    localHhMm?: string | null
    alertsRepo?: MarketAlertsRepository
  }
): DrawdownAlertEvaluationResult[] {
  const obsBySym = new Map<string, MarketPeakQuoteObservation>()
  for (const obs of observations) {
    obsBySym.set(obs.symbol.trim().toUpperCase(), obs)
  }

  const results: DrawdownAlertEvaluationResult[] = []

  for (const rule of rules) {
    if (rule.ruleType !== 'drawdown_from_peak_bps') continue
    const sym = rule.symbol.trim().toUpperCase()
    const obs = obsBySym.get(sym)
    if (!obs || obs.dataQuality === 'UNAVAILABLE') {
      results.push({
        ruleId: rule.id,
        symbol: sym,
        peakKind: obs?.peakKind ?? '52w',
        observedDrawdownBps: null,
        evaluation: null,
        unavailableReason: 'MISSING_REAL_PEAK_OBSERVATION'
      })
      continue
    }

    const drawdownBps = computeDrawdownFromPeakBps(obs.currentPrice, obs.peak52wOrAllTimePrice)
    if (drawdownBps === null) {
      results.push({
        ruleId: rule.id,
        symbol: sym,
        peakKind: obs.peakKind,
        observedDrawdownBps: null,
        evaluation: null,
        unavailableReason: 'INVALID_PRICE_OR_PEAK'
      })
      continue
    }

    const evaluation = options.alertsRepo
      ? options.alertsRepo.evaluateAndPersist(rule.id, drawdownBps, {
          nowIso: options.nowIso,
          localHhMm: options.localHhMm ?? null
        })
      : evaluateMarketAlertHysteresis(rule, drawdownBps, {
          nowIso: options.nowIso,
          localHhMm: options.localHhMm ?? null
        })

    results.push({
      ruleId: rule.id,
      symbol: sym,
      peakKind: obs.peakKind,
      observedDrawdownBps: drawdownBps,
      evaluation,
      unavailableReason: null
    })
  }

  return results
}

// ============================================================================
// 3. Morning Portfolio Daily Brief Generator (Privacy-Safe Notifications)
// ============================================================================

export interface DailyBriefFundContributionInput {
  fundCode: string
  fundNameZh: string
  fundNameEn: string
  confirmedPnlBaseMinor: number
  confirmedChangeBps: number
}

export interface DailyBriefIndexSnapshotInput {
  symbol: '^NDX' | '^GSPC' | '^DJI' | string
  nameZh: string
  nameEn: string
  changeBps: number | null
  drawdownFrom52wPeakBps: number | null
  dataQuality: DataQualityLevel
}

export interface DailyBriefEarningsItemInput {
  symbol: string
  companyName: string
  beijingTimeDisplay: string
  heldFundCount: number
  matchedDirectly: boolean
}

export interface DailyBriefSchedulePreferences {
  enabled: boolean
  /** Local Asia/Shanghai push time in HH:MM (e.g. '08:30'). */
  pushTimeHhMm: string
  /** Optional drawdown alert threshold in negative bps (e.g. -1000 = -10.00%). */
  drawdownThresholdBps: number
  quotaChangeNotify: boolean
  privacySafeNotification: boolean
}

export const DEFAULT_DAILY_BRIEF_SCHEDULE_PREFS: DailyBriefSchedulePreferences = {
  enabled: true,
  pushTimeHhMm: '08:30',
  drawdownThresholdBps: -1000,
  quotaChangeNotify: true,
  privacySafeNotification: true
}

export interface GenerateMorningDailyBriefInput {
  briefDate: string // YYYY-MM-DD
  locale: 'zh-CN' | 'en'
  baseCurrency: string
  privacyMode: boolean
  /** Confirmed official P&L across confirmed funds (null when 0 funds confirmed). */
  confirmedTotalPnlBaseMinor: number | null
  confirmedPortfolioReturnBps: number | null
  confirmedFundsCount: number
  totalTrackedFundsCount: number
  fundContributions: readonly DailyBriefFundContributionInput[]
  indices: readonly DailyBriefIndexSnapshotInput[]
  todayRelatedEarnings: readonly DailyBriefEarningsItemInput[]
  quotaAlerts: readonly QdiiQuotaChangeAlert[]
  upcomingSipCount: number
  settledSipCount: number
  generatedAt?: string
  riskRepo?: PortfolioRiskRepository
}

export interface GeneratedMorningDailyBrief {
  record: DailyBriefRecord
  navConfirmationRatioPct: number | null
  topContributor: DailyBriefFundContributionInput | null
  topDrag: DailyBriefFundContributionInput | null
  /** Privacy-safe notification headline + body (ZERO raw currency balances when privacyMode=true!). */
  notificationTitleZh: string
  notificationTitleEn: string
  notificationBodyZh: string
  notificationBodyEn: string
}

function formatSignedBps(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps)) return '--'
  const sign = bps > 0 ? '+' : ''
  return `${sign}${(bps / 100).toFixed(2)}%`
}

function formatSignedMinor(minor: number | null, currency: string, privacyMode: boolean): string {
  if (privacyMode) return '****'
  if (minor === null || !Number.isFinite(minor)) return '--'
  const sign = minor > 0 ? '+' : minor < 0 ? '-' : ''
  const absMajor = (Math.abs(minor) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  return `${sign}${absMajor} ${currency}`
}

/**
 * Generates the structured Morning Portfolio Daily Brief conforming strictly to `dailyBriefRecordSchema`,
 * optionally persisting it via `PortfolioRiskRepository.saveDailyBrief(...)`.
 * Strictly enforces Privacy Mode: when `privacyMode === true`, NO raw monetary figures appear in the
 * brief text or OS notification summary.
 */
export function generateMorningDailyBrief(
  input: GenerateMorningDailyBriefInput
): GeneratedMorningDailyBrief {
  const generatedAt = input.generatedAt ?? new Date().toISOString()
  const totalTracked = Math.max(0, Math.trunc(input.totalTrackedFundsCount))
  const confirmedCount = Math.max(0, Math.min(totalTracked, Math.trunc(input.confirmedFundsCount)))
  const navConfirmationRatioPct =
    totalTracked > 0 ? Math.round((confirmedCount / totalTracked) * 1000) / 10 : null

  const sortedByPnl = [...input.fundContributions].sort(
    (a, b) => b.confirmedPnlBaseMinor - a.confirmedPnlBaseMinor
  )
  const topContributor = sortedByPnl.find((f) => f.confirmedPnlBaseMinor > 0) ?? null
  const topDrag =
    [...sortedByPnl].reverse().find((f) => f.confirmedPnlBaseMinor < 0) ?? null

  // Section 1: Confirmed P&L + NAV Confirmation Ratio (with clean zero-holding market brief mode)
  const isZeroHoldingAccount = totalTracked === 0 && input.fundContributions.length === 0
  const pnlQuality: DataQualityLevel = isZeroHoldingAccount
    ? 'CONFIRMED'
    : confirmedCount === 0
      ? 'UNAVAILABLE'
      : confirmedCount < totalTracked
        ? 'PARTIAL'
        : 'CONFIRMED'

  const pnlAmountStr = formatSignedMinor(
    input.confirmedTotalPnlBaseMinor,
    input.baseCurrency,
    input.privacyMode
  )
  const pnlPctStr = formatSignedBps(input.confirmedPortfolioReturnBps)
  const navRatioZh =
    totalTracked > 0 ? `官方净值确认进度 ${confirmedCount}/${totalTracked}（${navConfirmationRatioPct}%）` : '当前为空仓观察模式'
  const navRatioEn =
    totalTracked > 0 ? `Official NAV confirmed ${confirmedCount}/${totalTracked} (${navConfirmationRatioPct}%)` : 'Watch-only market brief (no holdings yet)'

  const topContribZh = topContributor
    ? `最大贡献：${topContributor.fundNameZh}（${formatSignedBps(topContributor.confirmedChangeBps)}${input.privacyMode ? '' : ` / ${formatSignedMinor(topContributor.confirmedPnlBaseMinor, input.baseCurrency, false)}`}）`
    : '暂无正向贡献基金'
  const topContribEn = topContributor
    ? `Top contributor: ${topContributor.fundNameEn} (${formatSignedBps(topContributor.confirmedChangeBps)}${input.privacyMode ? '' : ` / ${formatSignedMinor(topContributor.confirmedPnlBaseMinor, input.baseCurrency, false)}`})`
    : 'No positive contributor yet'

  const topDragZh = topDrag
    ? `最大拖累：${topDrag.fundNameZh}（${formatSignedBps(topDrag.confirmedChangeBps)}${input.privacyMode ? '' : ` / ${formatSignedMinor(topDrag.confirmedPnlBaseMinor, input.baseCurrency, false)}`}）`
    : '暂无负向拖累基金'
  const topDragEn = topDrag
    ? `Top drag: ${topDrag.fundNameEn} (${formatSignedBps(topDrag.confirmedChangeBps)}${input.privacyMode ? '' : ` / ${formatSignedMinor(topDrag.confirmedPnlBaseMinor, input.baseCurrency, false)}`})`
    : 'No negative drag yet'

  const pnlSummaryZh = isZeroHoldingAccount
    ? '当前账户尚未录入持仓，本早报以简洁市场早报模式展示核心指数与宏观/财报动态。'
    : pnlQuality === 'UNAVAILABLE'
      ? `今日尚无已确认官方净值（${navRatioZh}），待基金公司披露正式净值后更新。`
      : `已确认正式收益 ${pnlPctStr}${input.privacyMode ? '' : `（${pnlAmountStr}）`}；${navRatioZh}；${topContribZh}；${topDragZh}。`
  const pnlSummaryEn = isZeroHoldingAccount
    ? 'No active holdings recorded yet; showing clean market brief with core indices and scheduled catalysts.'
    : pnlQuality === 'UNAVAILABLE'
      ? `No official NAV confirmed yet (${navRatioEn}); waiting for official disclosures.`
      : `Confirmed return ${pnlPctStr}${input.privacyMode ? '' : ` (${pnlAmountStr})`}; ${navRatioEn}; ${topContribEn}; ${topDragEn}.`

  // Section 2: 3 Major Indices & 52W Drawdown
  const availableIndices = input.indices.filter((idx) => idx.dataQuality !== 'UNAVAILABLE')
  const indicesQuality: DataQualityLevel =
    availableIndices.length === 0
      ? 'UNAVAILABLE'
      : availableIndices.length < input.indices.length
        ? 'PARTIAL'
        : combineDataQuality(availableIndices.map((i) => i.dataQuality))

  const indicesSummaryZh =
    availableIndices.length === 0
      ? '三大核心指数最新行情暂不可用。'
      : availableIndices
          .map(
            (i) =>
              `${i.nameZh} ${formatSignedBps(i.changeBps)}（距52周高点 ${formatSignedBps(i.drawdownFrom52wPeakBps)}）`
          )
          .join('；')
  const indicesSummaryEn =
    availableIndices.length === 0
      ? 'Major index quotes currently unavailable.'
      : availableIndices
          .map(
            (i) =>
              `${i.nameEn} ${formatSignedBps(i.changeBps)} (52W drawdown ${formatSignedBps(i.drawdownFrom52wPeakBps)})`
          )
          .join('; ')

  // Section 3: Today's Portfolio-Related Earnings
  const earningsSummaryZh =
    input.todayRelatedEarnings.length === 0
      ? '今日暂无与当前持仓直接或穿透相关的美股财报发布。'
      : input.todayRelatedEarnings
          .map(
            (e) =>
              `${e.symbol}（${e.beijingTimeDisplay}，${e.matchedDirectly ? '直接持有' : ''}${e.matchedDirectly && e.heldFundCount > 0 ? '+' : ''}${e.heldFundCount > 0 ? `${e.heldFundCount}只持仓基金覆盖` : ''}）`
          )
          .join('；')
  const earningsSummaryEn =
    input.todayRelatedEarnings.length === 0
      ? 'No earnings releases today matching your direct holdings or held funds.'
      : input.todayRelatedEarnings
          .map(
            (e) =>
              `${e.symbol} (${e.beijingTimeDisplay}, ${e.matchedDirectly ? 'Direct' : ''}${e.matchedDirectly && e.heldFundCount > 0 ? '+' : ''}${e.heldFundCount > 0 ? `${e.heldFundCount} held funds` : ''})`
          )
          .join('; ')

  // Section 4: Quota & SIP Alerts
  const quotaPartZh =
    input.quotaAlerts.length > 0
      ? `QDII 额度异动 ${input.quotaAlerts.length} 条：${input.quotaAlerts.slice(0, 3).map((a) => a.titleZh).join('、')}`
      : '无新增 QDII 额度异动'
  const quotaPartEn =
    input.quotaAlerts.length > 0
      ? `${input.quotaAlerts.length} QDII quota updates: ${input.quotaAlerts.slice(0, 3).map((a) => a.titleEn).join(', ')}`
      : 'No new QDII quota changes'

  const sipPartZh = `自动定投：已确认入账 ${input.settledSipCount} 笔，待执行 ${input.upcomingSipCount} 笔`
  const sipPartEn = `Auto-SIP: ${input.settledSipCount} settled, ${input.upcomingSipCount} upcoming`

  const sections: DailyBriefRecord['sections'] = [
    {
      id: 'confirmed_pnl',
      titleZh: '正式收益与净值确认',
      titleEn: 'Confirmed P&L & NAV Progress',
      summaryZh: pnlSummaryZh,
      summaryEn: pnlSummaryEn,
      dataQuality: pnlQuality
    },
    {
      id: 'indices_drawdown',
      titleZh: '核心指数与52周回撤',
      titleEn: 'Core Indices & 52W Drawdown',
      summaryZh: indicesSummaryZh,
      summaryEn: indicesSummaryEn,
      dataQuality: indicesQuality
    },
    {
      id: 'today_related_earnings',
      titleZh: '今日持仓相关财报',
      titleEn: 'Today Portfolio-Related Earnings',
      summaryZh: earningsSummaryZh,
      summaryEn: earningsSummaryEn,
      dataQuality: 'CONFIRMED'
    },
    {
      id: 'quota_and_sip_alerts',
      titleZh: '额度变化与定投提醒',
      titleEn: 'Quota Changes & SIP Reminders',
      summaryZh: `${quotaPartZh}；${sipPartZh}。`,
      summaryEn: `${quotaPartEn}; ${sipPartEn}.`,
      dataQuality: 'CONFIRMED'
    }
  ]

  const overallQuality = combineDataQuality(sections.map((s) => s.dataQuality))
  const headlineZh = isZeroHoldingAccount
    ? `${input.briefDate} 市场早报 · 核心指数与今日日程`
    : pnlQuality === 'UNAVAILABLE'
      ? `${input.briefDate} 持仓早报 · 净值待确认（${input.todayRelatedEarnings.length} 场相关财报 / ${input.quotaAlerts.length} 条额度动态）`
      : `${input.briefDate} 持仓早报 · 正式收益 ${pnlPctStr}（净值确认 ${confirmedCount}/${totalTracked}）`
  const headlineEn = isZeroHoldingAccount
    ? `${input.briefDate} Market Brief · Core Indices & Daily Schedule`
    : pnlQuality === 'UNAVAILABLE'
      ? `${input.briefDate} Daily Brief · NAV Pending (${input.todayRelatedEarnings.length} related earnings / ${input.quotaAlerts.length} quota alerts)`
      : `${input.briefDate} Daily Brief · Confirmed ${pnlPctStr} (NAV ${confirmedCount}/${totalTracked})`

  const credibility =
    overallQuality === 'UNAVAILABLE'
      ? createUnavailableCredibility({
          source: 'gildstep_morning_brief',
          fetchedAt: generatedAt,
          reasonCode: 'ALL_SECTIONS_UNAVAILABLE',
          reasonZh: '核心市场与净值数据暂不可用',
          reasonEn: 'Core market and NAV data currently unavailable'
        })
      : createCredibilityMetadata({
          source: 'gildstep_morning_brief',
          fetchedAt: generatedAt,
          observedAt: generatedAt,
          effectiveDate: input.briefDate,
          dataQuality: overallQuality,
          methodology: 'morning-portfolio-brief-v1'
        })

  const recordInput: Omit<DailyBriefRecord, 'id'> = {
    briefDate: input.briefDate,
    locale: input.locale,
    headlineZh,
    headlineEn,
    sections,
    credibility,
    generatedAt
  }

  const record: DailyBriefRecord = input.riskRepo
    ? input.riskRepo.saveDailyBrief(recordInput)
    : {
        id: `brief-${input.briefDate}-${input.locale}`,
        ...recordInput
      }

  // Strictly privacy-safe OS notification summary (NEVER emits raw monetary balances when privacyMode=true)
  const notificationTitleZh = isZeroHoldingAccount
    ? `星阶市场早报 · ${input.briefDate}`
    : `星阶持仓早报 · ${input.briefDate}`
  const notificationTitleEn = isZeroHoldingAccount
    ? `Gildstep Market Brief · ${input.briefDate}`
    : `Gildstep Morning Brief · ${input.briefDate}`
  const notificationBodyZh = isZeroHoldingAccount
    ? `核心指数已更新 · 今日关注财报 ${input.todayRelatedEarnings.length} 家 · 额度动态 ${input.quotaAlerts.length} 条`
    : input.privacyMode
      ? `正式收益 ${pnlPctStr} · 净值确认 ${confirmedCount}/${totalTracked} · 今日相关财报 ${input.todayRelatedEarnings.length} 家 · 额度提醒 ${input.quotaAlerts.length} 条（隐私模式已隐藏金额）`
      : `正式收益 ${pnlPctStr}（${pnlAmountStr}）· 净值确认 ${confirmedCount}/${totalTracked} · 今日相关财报 ${input.todayRelatedEarnings.length} 家 · 额度提醒 ${input.quotaAlerts.length} 条`
  const notificationBodyEn = isZeroHoldingAccount
    ? `Core indices updated · ${input.todayRelatedEarnings.length} earnings · ${input.quotaAlerts.length} quota updates`
    : input.privacyMode
      ? `Confirmed ${pnlPctStr} · NAV ${confirmedCount}/${totalTracked} · ${input.todayRelatedEarnings.length} related earnings · ${input.quotaAlerts.length} quota alerts (amounts hidden)`
      : `Confirmed ${pnlPctStr} (${pnlAmountStr}) · NAV ${confirmedCount}/${totalTracked} · ${input.todayRelatedEarnings.length} related earnings · ${input.quotaAlerts.length} quota alerts`

  const safeTopContributor: DailyBriefFundContributionInput | null = topContributor
    ? input.privacyMode
      ? { ...topContributor, confirmedPnlBaseMinor: 0 }
      : topContributor
    : null
  const safeTopDrag: DailyBriefFundContributionInput | null = topDrag
    ? input.privacyMode
      ? { ...topDrag, confirmedPnlBaseMinor: 0 }
      : topDrag
    : null

  return {
    record,
    navConfirmationRatioPct,
    topContributor: safeTopContributor,
    topDrag: safeTopDrag,
    notificationTitleZh,
    notificationTitleEn,
    notificationBodyZh,
    notificationBodyEn
  }
}
