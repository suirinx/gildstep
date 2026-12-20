// Pure deterministic short-term A-share sentiment, consecutive-board ladder,
// Space Dragon leader, hot theme & 5-phase emotion cycle engine for Gildstep v0.13.0.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale, type AppLocale } from '../i18n/core'
import type {
  ConsecutiveBoardTier,
  DragonTigerEntry,
  HotThemeSummary,
  LimitUpStockItem,
  ShortTermEmotionPhase,
  ShortTermSentimentSnapshot
} from '../types/domain'

export interface BuildShortTermSentimentInput {
  tradeDate: string
  limitUpStocks: readonly LimitUpStockItem[]
  brokenBoardStocks: readonly LimitUpStockItem[]
  limitDownCount: number
  dragonTigerList?: readonly DragonTigerEntry[]
  source?: string
  offlineFallback?: boolean
  locale?: AppLocale
  fetchedAt?: string
}

const MAX_TOP_THEMES = 6

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round1(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 10) / 10
  return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * Parses seal timestamps such as `"09:25:00"`, `"09:30"`, `"92500"`, or `"092500"`
 * into seconds since midnight for deterministic leader tie-breaking.
 */
export function parseSealTimeToSeconds(raw: string | null | undefined): number {
  if (!raw || typeof raw !== 'string') return Number.POSITIVE_INFINITY
  const trimmed = raw.trim()
  if (trimmed.length === 0) return Number.POSITIVE_INFINITY

  const colonMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (colonMatch) {
    const h = Number.parseInt(colonMatch[1], 10)
    const m = Number.parseInt(colonMatch[2], 10)
    const s = colonMatch[3] ? Number.parseInt(colonMatch[3], 10) : 0
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59 && s >= 0 && s <= 59) {
      return h * 3600 + m * 60 + s
    }
    return Number.POSITIVE_INFINITY
  }

  if (/^\d{5,6}$/.test(trimmed)) {
    const padded = trimmed.padStart(6, '0')
    const h = Number.parseInt(padded.slice(0, 2), 10)
    const m = Number.parseInt(padded.slice(2, 4), 10)
    const s = Number.parseInt(padded.slice(4, 6), 10)
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59 && s >= 0 && s <= 59) {
      return h * 3600 + m * 60 + s
    }
  }

  return Number.POSITIVE_INFINITY
}

/**
 * Ranks limit-up leaders deterministically:
 * 1. Highest `consecutiveBoards`
 * 2. Earliest `firstSealTime`
 * 3. Highest `sealedAmountYuan`
 * 4. Lexicographic `symbol` tie-break
 */
function compareLimitUpLeaders(a: LimitUpStockItem, b: LimitUpStockItem): number {
  if (b.consecutiveBoards !== a.consecutiveBoards) {
    return b.consecutiveBoards - a.consecutiveBoards
  }
  const timeA = parseSealTimeToSeconds(a.firstSealTime)
  const timeB = parseSealTimeToSeconds(b.firstSealTime)
  if (timeA !== timeB) {
    return timeA - timeB
  }
  const sealA = a.sealedAmountYuan !== null && Number.isFinite(a.sealedAmountYuan) ? a.sealedAmountYuan : -1
  const sealB = b.sealedAmountYuan !== null && Number.isFinite(b.sealedAmountYuan) ? b.sealedAmountYuan : -1
  if (sealB !== sealA) {
    return sealB - sealA
  }
  return a.symbol.localeCompare(b.symbol)
}

function classifyEmotionPhase(params: {
  limitUpCount: number
  brokenBoardCount: number
  limitDownCount: number
  sealRatePct: number | null
  brokenBoardRatePct: number | null
  maxConsecutiveBoards: number
}): ShortTermEmotionPhase {
  const {
    limitUpCount,
    brokenBoardCount,
    limitDownCount,
    sealRatePct,
    brokenBoardRatePct,
    maxConsecutiveBoards
  } = params

  const totalActivity = limitUpCount + brokenBoardCount + limitDownCount
  if (totalActivity === 0) {
    return 'insufficient'
  }

  const effSealRate = sealRatePct ?? 0
  const effBrokenRate = brokenBoardRatePct ?? (limitDownCount > 0 ? 100 : 0)

  if (limitUpCount < 25 || (limitDownCount >= 20 && maxConsecutiveBoards <= 3)) {
    return 'ice_point'
  }
  if (limitUpCount >= 85 && effSealRate >= 75 && maxConsecutiveBoards >= 5) {
    return 'climax'
  }
  if (effBrokenRate >= 38 || limitDownCount >= 18) {
    return 'divergence_retreat'
  }
  if (limitUpCount >= 50 && effSealRate >= 68 && maxConsecutiveBoards >= 4) {
    return 'fermentation'
  }
  return 'repair'
}

function computeEmotionScore(params: {
  phase: ShortTermEmotionPhase
  limitUpCount: number
  limitDownCount: number
  sealRatePct: number | null
  brokenBoardRatePct: number | null
  maxConsecutiveBoards: number
}): number {
  const {
    phase,
    limitUpCount,
    limitDownCount,
    sealRatePct,
    brokenBoardRatePct,
    maxConsecutiveBoards
  } = params

  if (phase === 'insufficient') {
    return 0
  }

  const effSealRate = sealRatePct ?? 0
  const effBrokenRate = brokenBoardRatePct ?? (limitDownCount > 0 ? 100 : 0)

  const breadthScore = clamp((limitUpCount / 100) * 40, 0, 40)
  const sealScore = clamp(((effSealRate - 40) / 50) * 25, 0, 25)
  const heightScore = clamp((maxConsecutiveBoards / 7) * 25, 0, 25)
  const riskPenalty = clamp(
    (limitDownCount / 25) * 18 + Math.max(0, effBrokenRate - 25) * 0.45,
    0,
    35
  )

  return Math.round(clamp(10 + breadthScore + sealScore + heightScore - riskPenalty, 1, 100))
}

function buildRiskDisciplineNote(phase: ShortTermEmotionPhase, locale: AppLocale): string {
  if (locale === 'en') {
    switch (phase) {
      case 'insufficient':
        return 'No active limit-up or limit-down telemetry available (market closed or offline fallback). Stay passive until verified market breadth is refreshed.'
      case 'ice_point':
        return 'Ice-point breadth with suppressed board height. Keep trial sizing strictly small, avoid unfocused mid-tier chasing, and protect capital.'
      case 'repair':
        return 'Sentiment is in early repair with stabilizing seal quality. Focus on high-turnover core theme leaders and enforce hard stop-loss levels.'
      case 'fermentation':
        return 'Mainline fermentation with constructive seal rate and rising board height. Favor disciplined leader confirmation or structured pullbacks over late laggards.'
      case 'climax':
        return 'Overheated climax carries elevated next-session divergence risk. Avoid aggressive chasing, tighten trailing take-profit rules, and preserve realized gains.'
      case 'divergence_retreat':
        return 'Elevated broken-board rate or expanding limit-downs signal divergence and retreat. Cut laggards decisively, reduce short-term exposure, and wait for selling exhaustion.'
    }
  }

  switch (phase) {
    case 'insufficient':
      return '暂无有效涨停与跌停实时数据（休市或处于离线降级模式），在刷新确认市场广度前保持观察纪律。'
    case 'ice_point':
      return '市场处于冰点试错期，连板高度与赚钱效应受压。严控试错仓位，拒绝无序抄底后排杂毛，优先保护本金安全。'
    case 'repair':
      return '情绪进入修复启动期，封板稳定性温和回升。聚焦换手充分的核心题材前排，严格执行预设止损纪律。'
    case 'fermentation':
      return '主升发酵期特征明确，封板率与空间高度同步抬升。以核心龙头确认或结构化分歧低吸为主，避免盲目追高后排跟风。'
    case 'climax':
      return '高潮过热期次日分歧兑现风险显著上升。严禁一致加速阶段激进追高，逐步收紧移动止盈并锁定已实现收益。'
    case 'divergence_retreat':
      return '炸板率攀升或跌停家数扩散，市场进入分歧退潮期。果断去弱留强、主动收缩短线仓位，耐心等待亏钱效应出清。'
  }
}

function buildDisclaimer(locale: AppLocale): string {
  if (locale === 'en') {
    return 'Public limit-up, broken-board, and Dragon-Tiger List telemetry is strictly for local market structure research and does not constitute investment advice. Short-term volatility is extreme; never commit living or obligation reserves.'
  }
  return '公开涨停池、炸板池与龙虎榜数据仅供本地市场结构研究，不构成任何投资建议；短线波动剧烈，严禁挪用生活与必付账单预留资金。'
}

/**
 * Pure deterministic builder for `ShortTermSentimentSnapshot`.
 * Aggregates consecutive-board ladder, Space Dragon leader, seal/broken rates,
 * top 6 themes, 5-phase emotion cycle, and calm bilingual risk discipline notes.
 */
export function buildShortTermSentimentSnapshotPure(
  input: BuildShortTermSentimentInput
): ShortTermSentimentSnapshot {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const tradeDate = input.tradeDate.trim()
  const source = input.source?.trim() || 'eastmoney_public'
  const offlineFallback = input.offlineFallback === true
  const fetchedAt = input.fetchedAt?.trim() || new Date().toISOString()

  const sealedBySymbol = new Map<string, LimitUpStockItem>()
  const brokenBySymbol = new Map<string, LimitUpStockItem>()

  for (const item of input.limitUpStocks ?? []) {
    if (!item || typeof item.symbol !== 'string' || item.symbol.trim().length === 0) continue
    const symbolKey = item.symbol.trim().toUpperCase()
    if (item.isBrokenBoard) {
      if (!brokenBySymbol.has(symbolKey)) {
        brokenBySymbol.set(symbolKey, {
          ...item,
          symbol: symbolKey,
          consecutiveBoards: Math.max(0, Math.trunc(item.consecutiveBoards || 0)),
          isBrokenBoard: true
        })
      }
      continue
    }
    const normalized: LimitUpStockItem = {
      ...item,
      symbol: symbolKey,
      consecutiveBoards: Math.max(1, Math.trunc(item.consecutiveBoards || 1)),
      reopenCount: Math.max(0, Math.trunc(item.reopenCount || 0)),
      isBrokenBoard: false
    }
    const existing = sealedBySymbol.get(symbolKey)
    if (!existing || compareLimitUpLeaders(normalized, existing) < 0) {
      sealedBySymbol.set(symbolKey, normalized)
    }
  }

  for (const item of input.brokenBoardStocks ?? []) {
    if (!item || typeof item.symbol !== 'string' || item.symbol.trim().length === 0) continue
    const symbolKey = item.symbol.trim().toUpperCase()
    if (sealedBySymbol.has(symbolKey)) continue
    if (!brokenBySymbol.has(symbolKey)) {
      brokenBySymbol.set(symbolKey, {
        ...item,
        symbol: symbolKey,
        consecutiveBoards: Math.max(0, Math.trunc(item.consecutiveBoards || 0)),
        reopenCount: Math.max(1, Math.trunc(item.reopenCount || 1)),
        isBrokenBoard: true
      })
    }
  }

  const sealedStocks = Array.from(sealedBySymbol.values())
  const brokenBoardList = Array.from(brokenBySymbol.values()).sort((a, b) => {
    const timeDiff = parseSealTimeToSeconds(a.firstSealTime) - parseSealTimeToSeconds(b.firstSealTime)
    if (timeDiff !== 0) return timeDiff
    return b.changePct - a.changePct || a.symbol.localeCompare(b.symbol)
  })

  // Group non-broken limit-up stocks into descending consecutive-board tiers (boards >= 1)
  const tierMap = new Map<number, LimitUpStockItem[]>()
  for (const stock of sealedStocks) {
    const boards = Math.max(1, stock.consecutiveBoards)
    const bucket = tierMap.get(boards) ?? []
    bucket.push(stock)
    tierMap.set(boards, bucket)
  }

  const boardLadder: ConsecutiveBoardTier[] = Array.from(tierMap.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([boards, stocks]) => {
      const sortedTierStocks = [...stocks].sort(compareLimitUpLeaders)
      return {
        boards,
        count: sortedTierStocks.length,
        stocks: sortedTierStocks
      }
    })

  const maxConsecutiveBoards = boardLadder.length > 0 ? boardLadder[0].boards : 0
  const spaceDragon =
    boardLadder.length > 0 && boardLadder[0].stocks.length > 0 ? boardLadder[0].stocks[0] : null

  const limitUpCount = sealedStocks.length
  const brokenBoardCount = brokenBoardList.length
  const limitDownCount = Math.max(
    0,
    Math.trunc(Number.isFinite(input.limitDownCount) ? input.limitDownCount : 0)
  )

  const attempts = limitUpCount + brokenBoardCount
  const sealRatePct = attempts > 0 ? round1((limitUpCount / attempts) * 100) : null
  const brokenBoardRatePct = sealRatePct !== null ? round1(100 - sealRatePct) : null

  // Aggregate top 6 hot industries / themes by limitUpCount
  const themeBuckets = new Map<string, LimitUpStockItem[]>()
  for (const stock of sealedStocks) {
    const rawTheme = (stock.industryOrTheme ?? '').trim()
    if (!rawTheme || rawTheme === '-' || rawTheme === '--') continue
    const list = themeBuckets.get(rawTheme) ?? []
    list.push(stock)
    themeBuckets.set(rawTheme, list)
  }

  const topThemes: HotThemeSummary[] = Array.from(themeBuckets.entries())
    .map(([theme, stocks]) => {
      const ranked = [...stocks].sort(compareLimitUpLeaders)
      const leader = ranked[0]
      return {
        theme,
        limitUpCount: ranked.length,
        maxBoards: leader.consecutiveBoards,
        leaderSymbol: leader.symbol,
        leaderName: leader.name
      }
    })
    .sort(
      (a, b) =>
        b.limitUpCount - a.limitUpCount ||
        b.maxBoards - a.maxBoards ||
        a.theme.localeCompare(b.theme)
    )
    .slice(0, MAX_TOP_THEMES)

  const emotionPhase = classifyEmotionPhase({
    limitUpCount,
    brokenBoardCount,
    limitDownCount,
    sealRatePct,
    brokenBoardRatePct,
    maxConsecutiveBoards
  })

  const emotionScore = computeEmotionScore({
    phase: emotionPhase,
    limitUpCount,
    limitDownCount,
    sealRatePct,
    brokenBoardRatePct,
    maxConsecutiveBoards
  })

  const dragonTigerList = [...(input.dragonTigerList ?? [])]

  return {
    tradeDate,
    source,
    offlineFallback,
    emotionPhase,
    emotionScore,
    limitUpCount,
    brokenBoardCount,
    limitDownCount,
    sealRatePct,
    brokenBoardRatePct,
    maxConsecutiveBoards,
    spaceDragon,
    boardLadder,
    brokenBoardList,
    topThemes,
    dragonTigerList,
    riskDisciplineNote: buildRiskDisciplineNote(emotionPhase, locale),
    disclaimer: buildDisclaimer(locale),
    fetchedAt
  }
}
