// Pure deterministic Beginner-Friendly Portfolio & Live Market Coaching Pack for Gildstep.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.
// Produces structured, plain-language, hallucination-free bilingual coaching context
// with strict privacy-mode redaction (`privacyRatioOnly`).

import type {
  CashMetricsSummary,
  ComputedPosition,
  CreditCardRecord,
  CurrencyCode,
  FxRateRecord,
  LookthroughResult,
  Market,
  PortfolioRiskExposureResult,
  PortfolioXrayResult,
  QuoteCacheRecord,
  StatementRemainingInfo
} from '../types/domain'
import type { ContradictionAuditReport } from './ledgerContradictionAuditor'

export type BeginnerHealthGrade = 'excellent' | 'good' | 'attention' | 'action_needed'

export interface BeginnerRiskItem {
  code:
    | 'single_concentration'
    | 'etf_overlap'
    | 'cash_buffer'
    | 'missing_price_or_fx'
    | 'ledger_contradictions'
    | 'credit_card_overdue'
  severity: 'high' | 'medium' | 'low'
  titleZh: string
  titleEn: string
  detailZh: string
  detailEn: string
  metricPct?: number | null
  count?: number
  affectedSymbols?: string[]
}

export interface BeginnerMoverItem {
  symbol: string
  market: Market
  /** Omitted in privacyRatioOnly mode to prevent editable display-name leaks */
  name?: string
  weightBps: number
  returnPct: number | null
  dailyChangePct: number | null
  direction: 'up' | 'down' | 'flat'
  /** Present only when privacyRatioOnly is false */
  unrealizedPnlBaseMinor?: number
}

export interface BeginnerQuoteWarningItem {
  symbol: string
  market: Market
  reason: 'missing_price' | 'stale_quote' | 'missing_fx'
  messageZh: string
  messageEn: string
}

export interface BeginnerUpcomingEarningsItem {
  symbol: string
  earningsDate: string
  daysUntil: number
  heldWeightBps: number
  timing: string | null
  noteZh: string
  noteEn: string
}

export interface BeginnerCreditCardBillItem {
  cardId: string
  cardLabel: string
  statementId: string
  dueDate: string
  daysUntilDue: number
  isOverdue: boolean
  currency: CurrencyCode
  /** Omitted when privacyRatioOnly is true */
  remainingMinor?: number
  noteZh: string
  noteEn: string
}

export interface BeginnerRecommendedAction {
  priority: 1 | 2 | 3
  actionCode: string
  titleZh: string
  titleEn: string
  detailZh: string
  detailEn: string
  suggestedTool?: string
  suggestedView?: string
}

export interface BeginnerEarningsScheduleSample {
  symbol: string
  companyName?: string | null
  earningsDate: string // YYYY-MM-DD
  timing?: string | null
}

export interface BeginnerBriefInput {
  asOfDate: string // YYYY-MM-DD
  baseCurrency: CurrencyCode
  privacyRatioOnly?: boolean
  positions: readonly ComputedPosition[]
  quotes?: readonly QuoteCacheRecord[]
  fxRates?: readonly FxRateRecord[]
  cashMetrics?: CashMetricsSummary | null
  riskExposure?: PortfolioRiskExposureResult | null
  lookthrough?: LookthroughResult | null
  contradictionReport?: ContradictionAuditReport | null
  upcomingEarnings?: readonly BeginnerEarningsScheduleSample[]
  statementsWithRemaining?: readonly StatementRemainingInfo[]
  creditCards?: readonly CreditCardRecord[]
  portfolioXray?: PortfolioXrayResult | null
  sensitiveLabels?: readonly string[]
  nowIso?: string
}

export interface BeginnerPortfolioBrief {
  generatedAt: string
  asOfDate: string
  baseCurrency: CurrencyCode
  privacyRatioOnly: boolean
  holdingCount: number
  healthScore: number
  healthGrade: BeginnerHealthGrade
  headlineZh: string
  headlineEn: string
  summaryBulletsZh: string[]
  summaryBulletsEn: string[]
  topRisks: BeginnerRiskItem[]
  topMovers: BeginnerMoverItem[]
  quoteFreshnessWarnings: BeginnerQuoteWarningItem[]
  upcomingEarnings7d: BeginnerUpcomingEarningsItem[]
  creditCardBillsDueSoon: BeginnerCreditCardBillItem[]
  contradictionSummary: {
    totalFindings: number
    errorCount: number
    warnCount: number
  }
  nextRecommendedActions: BeginnerRecommendedAction[]
  disclaimerZh: string
  disclaimerEn: string
}

function roundPct(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function diffDays(fromIso: string, toIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso) || !/^\d{4}-\d{2}-\d{2}$/.test(toIso)) return null
  const a = Date.parse(`${fromIso}T00:00:00Z`)
  const b = Date.parse(`${toIso}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  return Math.round((b - a) / 86_400_000)
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sanitizeBriefText(
  text: string,
  sensitiveLabels: readonly string[],
  trustedTickers: ReadonlySet<string>
): string {
  let out = text
    .replace(/[A-Za-z]:\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(/(?:\/(?:Users|home|tmp|var|etc|opt|mnt|Volumes|AppData)\/[^\s"'`,;)\]}]+)/gi, '[local-path]')
    .replace(/(?:¥|\$|HK\$|JP¥|S\$|€|£|₩|CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW)\s*[\d,]+(?:\.\d+)?/gi, '[amount]')
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, '[redacted]')

  for (const label of sensitiveLabels) {
    if (label.length < 2) continue
    out = out.replace(new RegExp(escapeRegExp(label), 'gi'), '[redacted]')
  }

  out = out.replace(/(?<!\d)\d{5,}(?:\.\d+)?(?!\d)/g, (match) =>
    trustedTickers.has(match) ? match : '[redacted]'
  )
  return out
}

export function buildBeginnerPortfolioBrief(input: BeginnerBriefInput): BeginnerPortfolioBrief {
  const privacyRatioOnly = input.privacyRatioOnly === true
  const generatedAt = input.nowIso ?? `${input.asOfDate}T00:00:00.000Z`

  const activePositions = input.positions.filter(
    (p) => !p.asset.archived && (p.quantityScaled > 0 || (p.marketValueBaseMinor ?? 0) > 0)
  )
  const quoteByAssetId = new Map((input.quotes ?? []).map((q) => [q.assetId, q]))
  const cardById = new Map((input.creditCards ?? []).map((c) => [c.id, c]))

  // Aggregate value & weights by canonical symbol
  const valueBySymbol = new Map<string, { symbol: string; market: Market; name: string; mv: number; pnl: number; cost: number; dailyChangePct: number | null }>()
  let totalPortfolioMv = 0

  for (const pos of activePositions) {
    const mv =
      pos.marketValueBaseMinor !== null && pos.marketValueBaseMinor > 0
        ? pos.marketValueBaseMinor
        : Math.max(0, pos.costBasisBaseMinor)
    totalPortfolioMv += mv
    const symKey = pos.asset.symbol.trim().toUpperCase()
    const quote = quoteByAssetId.get(pos.assetId)
    let dailyChangePct: number | null = null
    if (
      quote &&
      quote.prevCloseScaled &&
      quote.prevCloseScaled > 0 &&
      (quote.manualOverridePriceScaled ?? quote.officialPriceScaled) > 0
    ) {
      const cur = quote.manualOverridePriceScaled ?? quote.officialPriceScaled
      dailyChangePct = roundPct(((cur - quote.prevCloseScaled) / quote.prevCloseScaled) * 100)
    }

    const existing = valueBySymbol.get(symKey)
    if (existing) {
      existing.mv += mv
      existing.pnl += pos.unrealizedPnlBaseMinor
      existing.cost += pos.costBasisBaseMinor
      if (existing.dailyChangePct === null && dailyChangePct !== null) {
        existing.dailyChangePct = dailyChangePct
      }
    } else {
      valueBySymbol.set(symKey, {
        symbol: symKey,
        market: pos.asset.market,
        name: pos.asset.name,
        mv,
        pnl: pos.unrealizedPnlBaseMinor,
        cost: pos.costBasisBaseMinor,
        dailyChangePct
      })
    }
  }

  const symbolList = Array.from(valueBySymbol.values()).map((item) => {
    const weightBps =
      totalPortfolioMv > 0 ? Math.round((item.mv / totalPortfolioMv) * 10_000) : 0
    const returnPct = item.cost > 0 ? roundPct((item.pnl / item.cost) * 100) : null
    return { ...item, weightBps, returnPct }
  })

  // 1. Quote Freshness & FX Warnings
  const quoteFreshnessWarnings: BeginnerQuoteWarningItem[] = []
  const seenQuoteWarn = new Set<string>()
  for (const pos of activePositions) {
    const sym = pos.asset.symbol.trim().toUpperCase()
    if (pos.missingPrice && !seenQuoteWarn.has(`${sym}:missing_price`)) {
      seenQuoteWarn.add(`${sym}:missing_price`)
      quoteFreshnessWarnings.push({
        symbol: sym,
        market: pos.asset.market,
        reason: 'missing_price',
        messageZh: `${sym} 暂无最新行情，当前按成本价估值，盈亏可能未更新。`,
        messageEn: `${sym} has no live price cached; currently valued at cost basis.`
      })
    } else if (pos.isStale && !seenQuoteWarn.has(`${sym}:stale_quote`)) {
      seenQuoteWarn.add(`${sym}:stale_quote`)
      quoteFreshnessWarnings.push({
        symbol: sym,
        market: pos.asset.market,
        reason: 'stale_quote',
        messageZh: `${sym} 的行情已过期，建议刷新行情或切换行情源。`,
        messageEn: `${sym} quote is stale — refresh quotes or switch quote source.`
      })
    }
    if (pos.missingFx && !seenQuoteWarn.has(`${sym}:missing_fx`)) {
      seenQuoteWarn.add(`${sym}:missing_fx`)
      quoteFreshnessWarnings.push({
        symbol: sym,
        market: pos.asset.market,
        reason: 'missing_fx',
        messageZh: `${sym} (${pos.asset.currency}) 缺少折算 ${input.baseCurrency} 的汇率。`,
        messageEn: `${sym} (${pos.asset.currency}) is missing an FX rate to ${input.baseCurrency}.`
      })
    }
  }

  // 2. Top Movers (by daily change if available, else unrealized return)
  const moversRanked = [...symbolList]
    .filter((s) => s.dailyChangePct !== null || s.returnPct !== null)
    .sort((a, b) => {
      const scoreA = Math.abs(a.dailyChangePct ?? a.returnPct ?? 0)
      const scoreB = Math.abs(b.dailyChangePct ?? b.returnPct ?? 0)
      return scoreB - scoreA
    })
    .slice(0, 6)

  const topMovers: BeginnerMoverItem[] = moversRanked.map((m) => {
    const primaryMove = m.dailyChangePct ?? m.returnPct ?? 0
    return {
      symbol: m.symbol,
      market: m.market,
      ...(privacyRatioOnly ? {} : { name: m.name }),
      weightBps: m.weightBps,
      returnPct: m.returnPct,
      dailyChangePct: m.dailyChangePct,
      direction: primaryMove > 0.05 ? 'up' : primaryMove < -0.05 ? 'down' : 'flat',
      ...(privacyRatioOnly ? {} : { unrealizedPnlBaseMinor: m.pnl })
    }
  })

  // 3. Upcoming 7-Day Top-50 Earnings touching held symbols
  const upcomingEarnings7d: BeginnerUpcomingEarningsItem[] = []
  const heldWeightMap = new Map(symbolList.map((s) => [s.symbol, s.weightBps]))
  for (const row of input.upcomingEarnings ?? []) {
    const sym = row.symbol.trim().toUpperCase()
    const heldBps = heldWeightMap.get(sym)
    if (heldBps === undefined) continue
    const d = diffDays(input.asOfDate, row.earningsDate)
    if (d === null || d < 0 || d > 7) continue
    upcomingEarnings7d.push({
      symbol: sym,
      earningsDate: row.earningsDate,
      daysUntil: d,
      heldWeightBps: heldBps,
      timing: row.timing ?? null,
      noteZh:
        d === 0
          ? `${sym}（占持仓 ${roundPct(heldBps / 100)}%）今日发布财报，短期波动可能放大。`
          : `${sym}（占持仓 ${roundPct(heldBps / 100)}%）将在 ${d} 天后（${row.earningsDate}）发布财报，建议提前留意仓位波动。`,
      noteEn:
        d === 0
          ? `${sym} (${roundPct(heldBps / 100)}% of holdings) reports earnings today — expect elevated short-term volatility.`
          : `${sym} (${roundPct(heldBps / 100)}% of holdings) reports earnings in ${d} day(s) on ${row.earningsDate}.`
    })
  }
  upcomingEarnings7d.sort((a, b) => a.daysUntil - b.daysUntil || b.heldWeightBps - a.heldWeightBps)

  // 4. Credit Card Bills Due Soon (<= 7 days or overdue)
  const creditCardBillsDueSoon: BeginnerCreditCardBillItem[] = []
  for (const st of input.statementsWithRemaining ?? []) {
    if (st.remainingMinor <= 0) continue
    const d = diffDays(input.asOfDate, st.dueDate)
    if (d === null) continue
    const isOverdue = st.isOverdue || d < 0
    if (!isOverdue && d > 7) continue
    const card = cardById.get(st.cardId)
    const cardLabel = privacyRatioOnly
      ? 'Credit Card'
      : card
        ? `${card.cardName}${card.last4 ? ` (${card.last4})` : ''}`
        : st.cardId
    creditCardBillsDueSoon.push({
      cardId: st.cardId,
      cardLabel,
      statementId: st.statementId,
      dueDate: st.dueDate,
      daysUntilDue: d,
      isOverdue,
      currency: st.currency,
      ...(privacyRatioOnly ? {} : { remainingMinor: st.remainingMinor }),
      noteZh: isOverdue
        ? `有一笔信用卡账单（到期日 ${st.dueDate}）已逾期 ${Math.abs(d)} 天，请优先核对还款。`
        : d === 0
          ? `有一笔信用卡账单今日（${st.dueDate}）到期，请注意按时还款。`
          : `有一笔信用卡账单将在 ${d} 天后（${st.dueDate}）到期，请确认还款账户余额充足。`,
      noteEn: isOverdue
        ? `A credit card bill due ${st.dueDate} is ${Math.abs(d)} day(s) overdue — verify or record payment promptly.`
        : d === 0
          ? `A credit card bill is due today (${st.dueDate}) — confirm repayment.`
          : `A credit card bill is due in ${d} day(s) on ${st.dueDate} — verify linked cash balance.`
    })
  }
  creditCardBillsDueSoon.sort((a, b) => a.daysUntilDue - b.daysUntilDue)

  // 5. Plain-Language Top Risks
  const topRisks: BeginnerRiskItem[] = []
  const nextRecommendedActions: BeginnerRecommendedAction[] = []

  // 5a. Single-asset concentration
  const largest = [...symbolList].sort((a, b) => b.weightBps - a.weightBps)[0]
  if (largest && largest.weightBps >= 2500) {
    const pct = roundPct(largest.weightBps / 100)
    const high = largest.weightBps >= 3500
    topRisks.push({
      code: 'single_concentration',
      severity: high ? 'high' : 'medium',
      titleZh: `单一标的仓位偏重 (${largest.symbol})`,
      titleEn: `Single-holding concentration (${largest.symbol})`,
      detailZh: `${largest.symbol} 占当前投资组合的 ${pct}%，单个标的波动会对整体收益产生较大影响。`,
      detailEn: `${largest.symbol} accounts for ${pct}% of your portfolio — a single move heavily affects overall results.`,
      metricPct: pct,
      affectedSymbols: [largest.symbol]
    })
    nextRecommendedActions.push({
      priority: high ? 1 : 2,
      actionCode: 'review_concentration',
      titleZh: `检查 ${largest.symbol} 的目标仓位上限`,
      titleEn: `Review target allocation cap for ${largest.symbol}`,
      detailZh: '可在「再平衡」页面设定目标权重，用增量资金优先补齐低配标的来温和分散风险。',
      detailEn: 'Set target weights in Rebalance and direct new contributions to underweight holdings to diversify gradually.',
      suggestedTool: 'manage_rebalance_targets',
      suggestedView: 'rebalance'
    })
  }

  // 5b. Look-through ETF overlap
  const highOverlapIndexes = (input.lookthrough?.unifiedIndexExposures ?? []).filter(
    (g) => g.contributors.length >= 2 && g.weightBps >= 2000
  )
  const highOverlapStocks = (input.lookthrough?.items ?? []).filter(
    (it) => it.contributors.length >= 2 && it.totalKnownWeightBps >= 1200
  )
  if (highOverlapIndexes.length > 0 || highOverlapStocks.length > 0) {
    const topGroup = highOverlapIndexes[0]
    const overlapPct = topGroup
      ? roundPct(topGroup.weightPct)
      : roundPct((highOverlapStocks[0]?.totalKnownWeightBps ?? 0) / 100)
    const syms = topGroup
      ? topGroup.contributors.map((c) => c.symbol)
      : [highOverlapStocks[0]!.underlyingSymbol]
    topRisks.push({
      code: 'etf_overlap',
      severity: overlapPct >= 30 ? 'high' : 'medium',
      titleZh: '多只基金/ETF 存在穿透重叠',
      titleEn: 'Look-through ETF/fund overlap detected',
      detailZh: topGroup
        ? `${syms.join(' / ')} 多只产品实质上都在跟踪 ${topGroup.indexNameZh}，穿透合并占比达到 ${overlapPct}%，看似分散实则同涨同跌。`
        : `多个持仓在底层重仓了同一成分股（合并占比 ${overlapPct}%），分散度低于表面持仓数量。`,
      detailEn: topGroup
        ? `${syms.join(' / ')} all track ${topGroup.indexNameEn} (${overlapPct}% combined look-through weight), creating hidden concentration.`
        : `Multiple funds share top underlying holdings (${overlapPct}% combined weight), reducing true diversification.`,
      metricPct: overlapPct,
      affectedSymbols: syms
    })
  }

  // 5c. Cash buffer / shortfall
  const hasShortfall = (input.cashMetrics?.accountShortfalls?.length ?? 0) > 0
  if (hasShortfall) {
    const shortfallCount = input.cashMetrics?.accountShortfalls?.length ?? 1
    topRisks.push({
      code: 'cash_buffer',
      severity: 'high',
      titleZh: '近期必付账单现金预留不足',
      titleEn: 'Cash buffer shortfall for upcoming mandatory bills',
      detailZh: `有 ${shortfallCount} 个扣款账户的可用现金不足以覆盖窗口期内的信用卡或固定支出，建议优先留足备付金再考虑加仓。`,
      detailEn: `${shortfallCount} linked cash account(s) have insufficient liquidity to cover upcoming mandatory obligations — top up cash before adding risk assets.`,
      count: shortfallCount
    })
    nextRecommendedActions.push({
      priority: 1,
      actionCode: 'cover_cash_shortfall',
      titleZh: '优先补足账单扣款账户备付金',
      titleEn: 'Top up cash buffer for upcoming bills',
      detailZh: '打开「账单与现金流」核对扣款账户缺口，避免自动扣款失败或逾期。',
      detailEn: 'Open Obligations to inspect cash reserve gaps and ensure upcoming auto-debits clear smoothly.',
      suggestedView: 'obligations'
    })
  }

  // 5d. Overdue credit cards
  const overdueCards = creditCardBillsDueSoon.filter((c) => c.isOverdue)
  if (overdueCards.length > 0) {
    topRisks.push({
      code: 'credit_card_overdue',
      severity: 'high',
      titleZh: `存在 ${overdueCards.length} 笔逾期未还信用卡账单`,
      titleEn: `${overdueCards.length} overdue credit card statement(s)`,
      detailZh: '请尽快确认是否已实际还款但尚未记账，或在账单中心补录还款记录。',
      detailEn: 'Confirm whether repayment was already made outside the app, or record the repayment in Obligations.',
      count: overdueCards.length
    })
  }

  // 5e. Missing prices / stale quotes / missing FX
  if (quoteFreshnessWarnings.length > 0) {
    topRisks.push({
      code: 'missing_price_or_fx',
      severity: quoteFreshnessWarnings.some((w) => w.reason === 'missing_fx') ? 'medium' : 'low',
      titleZh: `${quoteFreshnessWarnings.length} 项行情或汇率待更新`,
      titleEn: `${quoteFreshnessWarnings.length} missing/stale quote or FX warning(s)`,
      detailZh: '部分标的缺少最新价格或折算汇率，会导致总资产与收益统计不够准确。',
      detailEn: 'Some holdings lack fresh market prices or FX conversion rates, making valuation figures approximate.',
      count: quoteFreshnessWarnings.length,
      affectedSymbols: quoteFreshnessWarnings.map((w) => w.symbol)
    })
    nextRecommendedActions.push({
      priority: 2,
      actionCode: 'refresh_quotes_or_fx',
      titleZh: '刷新行情或补充手动估值/汇率',
      titleEn: 'Refresh market quotes or set manual overrides',
      detailZh: '可一键刷新行情，若当前行情源受限可切换备用行情源或为场外资产设置手动价格。',
      detailEn: 'Trigger a quote refresh, switch quote source if degraded, or set a manual price/FX override.',
      suggestedTool: 'trigger_market_sync',
      suggestedView: 'holdings'
    })
  }

  // 5f. Ledger contradictions
  const contradictionSummary = {
    totalFindings: input.contradictionReport?.summary.totalFindings ?? 0,
    errorCount: input.contradictionReport?.summary.errorCount ?? 0,
    warnCount: input.contradictionReport?.summary.warnCount ?? 0
  }
  if (contradictionSummary.totalFindings > 0) {
    topRisks.push({
      code: 'ledger_contradictions',
      severity: contradictionSummary.errorCount > 0 ? 'high' : 'medium',
      titleZh: `历史账本发现 ${contradictionSummary.totalFindings} 项逻辑异常`,
      titleEn: `${contradictionSummary.totalFindings} historical ledger contradiction(s) found`,
      detailZh: `其中严重错误 ${contradictionSummary.errorCount} 项、提醒 ${contradictionSummary.warnCount} 项（如重复记账、单价/金额不匹配或漏记拆股），建议先修复账本再做收益复盘。`,
      detailEn: `Includes ${contradictionSummary.errorCount} error(s) and ${contradictionSummary.warnCount} warning(s) (e.g., duplicates, formula mismatches, or unadjusted splits) — clean up ledger entries before evaluating returns.`,
      count: contradictionSummary.totalFindings
    })
    nextRecommendedActions.push({
      priority: contradictionSummary.errorCount > 0 ? 1 : 2,
      actionCode: 'repair_ledger_contradictions',
      titleZh: '运行账本异常巡检并预览批量修复',
      titleEn: 'Inspect and dry-run ledger contradiction repairs',
      detailZh: '可先以 dryRun 预览自动修复方案，确认无误后执行（每步写入均支持一键撤销回滚）。',
      detailEn: 'Preview automated repairs with dryRun first, then commit safely — every write creates an undoable snapshot.',
      suggestedTool: 'batch_repair_ledger',
      suggestedView: 'journal'
    })
  }

  if (upcomingEarnings7d.length > 0) {
    nextRecommendedActions.push({
      priority: 3,
      actionCode: 'watch_upcoming_earnings',
      titleZh: `留意未来 7 天持仓财报 (${upcomingEarnings7d.map((e) => e.symbol).slice(0, 3).join(', ')})`,
      titleEn: `Track upcoming 7-day held earnings (${upcomingEarnings7d.map((e) => e.symbol).slice(0, 3).join(', ')})`,
      detailZh: '财报前后股价波动通常较大，避免在情绪冲动下追涨杀跌，先确认止盈止损计划。',
      detailEn: 'Volatility tends to spike around earnings — review your thesis and avoid emotional chasing.',
      suggestedView: 'market'
    })
  }

  if (nextRecommendedActions.length === 0) {
    nextRecommendedActions.push({
      priority: 3,
      actionCode: 'steady_monthly_checkin',
      titleZh: '组合结构整体健康，保持定期盘点即可',
      titleEn: 'Portfolio looks tidy — maintain periodic check-ins',
      detailZh: '当前未发现明显现金缺口或账本矛盾，建议按月核对余额与目标配置漂移。',
      detailEn: 'No urgent cash shortfalls or ledger errors detected — continue regular monthly check-ins.',
      suggestedView: 'overview'
    })
  }

  nextRecommendedActions.sort((a, b) => a.priority - b.priority)

  // 6. Health Score & Grade
  const baseScore = input.portfolioXray?.score ?? 100
  let adjustedScore = baseScore
  if (!input.portfolioXray) {
    for (const r of topRisks) {
      adjustedScore -= r.severity === 'high' ? 18 : r.severity === 'medium' ? 10 : 5
    }
  } else {
    adjustedScore -= Math.min(25, contradictionSummary.errorCount * 8 + contradictionSummary.warnCount * 3)
  }
  const healthScore = Math.max(0, Math.min(100, Math.round(adjustedScore)))
  const healthGrade: BeginnerHealthGrade =
    healthScore >= 85
      ? 'excellent'
      : healthScore >= 70
        ? 'good'
        : healthScore >= 50
          ? 'attention'
          : 'action_needed'

  const headlineZh =
    healthGrade === 'excellent'
      ? `组合健康度 ${healthScore} 分（优秀）：账本与风险结构整体稳健。`
      : healthGrade === 'good'
        ? `组合健康度 ${healthScore} 分（良好）：整体可控，有 ${topRisks.length} 项小细节可顺手优化。`
        : healthGrade === 'attention'
          ? `组合健康度 ${healthScore} 分（需留意）：发现 ${topRisks.length} 项风险或账本问题，建议按优先级处理。`
          : `组合健康度 ${healthScore} 分（建议优先处理）：存在高优先级现金、账单或账本异常，建议先核查再操作。`

  const headlineEn =
    healthGrade === 'excellent'
      ? `Portfolio health ${healthScore}/100 (Excellent): ledger and risk posture look well-balanced.`
      : healthGrade === 'good'
        ? `Portfolio health ${healthScore}/100 (Good): broadly healthy with ${topRisks.length} minor item(s) to tidy up.`
        : healthGrade === 'attention'
          ? `Portfolio health ${healthScore}/100 (Needs Attention): ${topRisks.length} risk or ledger item(s) worth addressing.`
          : `Portfolio health ${healthScore}/100 (Action Needed): high-priority cash, bill, or ledger issues should be resolved first.`

  const summaryBulletsZh: string[] = [
    `当前跟踪 ${symbolList.length} 个活跃持仓标的，待处理账本异常 ${contradictionSummary.totalFindings} 项。`,
    upcomingEarnings7d.length > 0
      ? `未来 7 天内有 ${upcomingEarnings7d.length} 只持仓标的将发布财报（${upcomingEarnings7d.map((e) => e.symbol).join('、')}）。`
      : '未来 7 天内暂无已知的美股 Top-50 持仓财报发布。',
    creditCardBillsDueSoon.length > 0
      ? `未来 7 天内有 ${creditCardBillsDueSoon.length} 笔信用卡账单即将到期或已逾期。`
      : '未来 7 天内暂无即将到期或逾期的未还信用卡账单。'
  ]

  const summaryBulletsEn: string[] = [
    `Tracking ${symbolList.length} active holding symbol(s) with ${contradictionSummary.totalFindings} ledger audit finding(s).`,
    upcomingEarnings7d.length > 0
      ? `${upcomingEarnings7d.length} held symbol(s) report earnings within 7 days (${upcomingEarnings7d.map((e) => e.symbol).join(', ')}).`
      : 'No known Top-50 earnings touching your held symbols in the next 7 days.',
    creditCardBillsDueSoon.length > 0
      ? `${creditCardBillsDueSoon.length} unpaid credit card bill(s) are overdue or due within 7 days.`
      : 'No unpaid credit card bills due or overdue in the next 7 days.'
  ]

  const brief: BeginnerPortfolioBrief = {
    generatedAt,
    asOfDate: input.asOfDate,
    baseCurrency: input.baseCurrency,
    privacyRatioOnly,
    holdingCount: symbolList.length,
    healthScore,
    healthGrade,
    headlineZh,
    headlineEn,
    summaryBulletsZh,
    summaryBulletsEn,
    topRisks,
    topMovers,
    quoteFreshnessWarnings,
    upcomingEarnings7d,
    creditCardBillsDueSoon,
    contradictionSummary,
    nextRecommendedActions,
    disclaimerZh: '仅用于个人账本整理与风险科普辅助，不构成投资建议或收益承诺。',
    disclaimerEn: 'For personal recordkeeping and educational coaching only; not investment advice.'
  }

  if (!privacyRatioOnly) return brief

  const trustedTickers = new Set(
    symbolList.map((s) => s.symbol).filter((sym) => /^\d{4,6}$/.test(sym))
  )
  const sensitiveLabels = [...(input.sensitiveLabels ?? [])].sort((a, b) => b.length - a.length)
  return redactBeginnerBriefForPrivacy(brief, { sensitiveLabels, trustedNumericTickers: trustedTickers })
}

export function redactBeginnerBriefForPrivacy(
  brief: BeginnerPortfolioBrief,
  options?: { sensitiveLabels?: readonly string[]; trustedNumericTickers?: ReadonlySet<string> }
): BeginnerPortfolioBrief {
  const labels = [...(options?.sensitiveLabels ?? [])].sort((a, b) => b.length - a.length)
  const trusted = options?.trustedNumericTickers ?? new Set<string>()
  const clean = (s: string) => sanitizeBriefText(s, labels, trusted)

  return {
    ...brief,
    privacyRatioOnly: true,
    headlineZh: clean(brief.headlineZh),
    headlineEn: clean(brief.headlineEn),
    summaryBulletsZh: brief.summaryBulletsZh.map(clean),
    summaryBulletsEn: brief.summaryBulletsEn.map(clean),
    topRisks: brief.topRisks.map((r) => ({
      ...r,
      titleZh: clean(r.titleZh),
      titleEn: clean(r.titleEn),
      detailZh: clean(r.detailZh),
      detailEn: clean(r.detailEn)
    })),
    topMovers: brief.topMovers.map((m) => {
      const { name: _name, unrealizedPnlBaseMinor: _pnl, ...rest } = m
      return rest
    }),
    quoteFreshnessWarnings: brief.quoteFreshnessWarnings.map((w) => ({
      ...w,
      messageZh: clean(w.messageZh),
      messageEn: clean(w.messageEn)
    })),
    upcomingEarnings7d: brief.upcomingEarnings7d.map((e) => ({
      ...e,
      noteZh: clean(e.noteZh),
      noteEn: clean(e.noteEn)
    })),
    creditCardBillsDueSoon: brief.creditCardBillsDueSoon.map((c) => {
      const { remainingMinor: _rem, ...rest } = c
      return {
        ...rest,
        cardLabel: 'Credit Card',
        noteZh: clean(c.noteZh),
        noteEn: clean(c.noteEn)
      }
    }),
    nextRecommendedActions: brief.nextRecommendedActions.map((a) => ({
      ...a,
      titleZh: clean(a.titleZh),
      titleEn: clean(a.titleEn),
      detailZh: clean(a.detailZh),
      detailEn: clean(a.detailEn)
    }))
  }
}
